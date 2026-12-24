import {
  assets,
  type Availability,
  type Brief,
  type ReplenishmentRequirement,
} from "./model"

export const LOW_STOCK_THRESHOLD_RATIO = 0.2
export const stockThreshold = (total: number) =>
  Math.ceil(total * LOW_STOCK_THRESHOLD_RATIO)

export function stockWarning(
  assetId: string,
  requested: number,
  available: number,
) {
  const asset = assets.find((entry) => entry.id === assetId)
  if (!asset || requested <= 0) return null
  const threshold = stockThreshold(asset.stock)
  const shortage = Math.max(0, requested - available)
  if (shortage) return { reason: "shortage" as const, shortage, threshold }
  if (available - requested <= threshold)
    return { reason: "low_stock" as const, shortage: 0, threshold }
  return null
}

export const stockConfirmationKey = (
  brief: Brief,
  assetId: string,
  requested: number,
  available: number,
) => JSON.stringify([assetId, brief.start, brief.end, requested, available])

export interface StockConfirmationSnapshot {
  assetId: string
  start: string
  end: string
  requested: number
  available: number
  shortage: number
  neededByDate: string
}

export type StockRequestReviewState =
  | { state: "ok" }
  | { state: "unrequested"; shortage: number; reason: "shortage" | "low_stock" }
  | { state: "requested"; snapshot: StockConfirmationSnapshot }
  | {
      state: "needs_review"
      snapshot: StockConfirmationSnapshot
      uncoveredShortage: number
      timingConflict: boolean
      oldNeededBy: string
      newNeededBy: string
      recalculatedShortage: number
    }

const dateOnly = (iso: string) => (iso ? iso.slice(0, 10) : "")

export function parseStockConfirmation(
  raw?: string,
): StockConfirmationSnapshot | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.length >= 5) {
      const [assetId, start, end, requested, available] = parsed
      if (
        typeof assetId === "string" &&
        typeof start === "string" &&
        typeof end === "string" &&
        typeof requested === "number" &&
        typeof available === "number"
      ) {
        return {
          assetId,
          start,
          end,
          requested,
          available,
          shortage: Math.max(0, requested - available),
          neededByDate: dateOnly(start),
        }
      }
    }
  } catch {
    return null
  }
  return null
}

/**
 * Rechecks availability, quantity, and needed-by date against an existing
 * replenishment confirmation so Client Brief edits keep valid requests marked
 * Requested and flag uncovered shortages or earlier-date timing conflicts.
 */
export function evaluateStockRequestStatus(
  brief: Brief,
  row: { assetId: string; quantity: number; stockConfirmation?: string },
  available: number,
): StockRequestReviewState {
  const warning = stockWarning(row.assetId, row.quantity, available)
  if (!warning || warning.reason !== "shortage") return { state: "ok" }
  const snapshot = parseStockConfirmation(row.stockConfirmation)
  if (!snapshot || snapshot.assetId !== row.assetId) {
    return {
      state: "unrequested",
      shortage: warning.shortage,
      reason: warning.reason,
    }
  }
  const recalculatedShortage = warning.shortage
  const uncoveredShortage = Math.max(0, recalculatedShortage - snapshot.shortage)
  const newNeededBy = dateOnly(brief.start)
  const oldNeededBy = snapshot.neededByDate
  const timingConflict = Boolean(
    newNeededBy && oldNeededBy && newNeededBy < oldNeededBy,
  )
  if (uncoveredShortage > 0 || timingConflict) {
    return {
      state: "needs_review",
      snapshot,
      uncoveredShortage,
      timingConflict,
      oldNeededBy,
      newNeededBy,
      recalculatedShortage,
    }
  }
  return { state: "requested", snapshot }
}

export function unconfirmedStockWarnings(
  brief: Brief,
  availability: Availability[],
) {
  return brief.requirements.filter((row) => {
    const available = availability.find(
      (entry) => entry.assetId === row.assetId,
    )?.available
    if (available === undefined) return false
    const status = evaluateStockRequestStatus(brief, row, available)
    return status.state === "unrequested" || status.state === "needs_review"
  })
}

/** Rebuild, rather than append: one pending record per event/asset; resolved rows disappear. */
export function withStockState(
  brief: Brief,
  availability: Availability[],
  eventId: string,
): Brief {
  const replenishments: ReplenishmentRequirement[] = []
  const seen = new Set<string>()
  const requirements = brief.requirements.map((row) => {
    const available = availability.find(
      (entry) => entry.assetId === row.assetId,
    )?.available
    if (available === undefined) return row
    const warning = stockWarning(row.assetId, row.quantity, available)
    const isShortage = warning?.reason === "shortage"
    if (isShortage && !seen.has(row.assetId)) {
      seen.add(row.assetId)
      replenishments.push({
        id: `${eventId}:${row.assetId}`,
        eventId,
        assetId: row.assetId,
        start: brief.start,
        end: brief.end,
        requested: row.quantity,
        available,
        shortage: warning.shortage,
        threshold: warning.threshold,
        reason: warning.reason,
        status: "pending",
      })
    }
    if (isShortage && parseStockConfirmation(row.stockConfirmation)?.assetId === row.assetId) {
      return row
    }
    const { stockConfirmation: _old, ...rest } = row
    return rest
  })
  return {
    ...brief,
    requirements,
    ...(replenishments.length || brief.replenishments
      ? { replenishments }
      : {}),
  }
}
