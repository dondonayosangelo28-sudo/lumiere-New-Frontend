import { finalizeVerifiedReturns, recordIncidentInDraft } from "./store-returns"
import { qualityInspectionEnabled } from "./quality-inspection"
import { matchesAccountRef } from "./identity-helpers"
import { oldSystemApis, v51ContractApis } from "./apiClients"
import { withOperationsAndAuthLocks } from "./storage-coordination"
import { getStorageErrorMessage } from "./storage-errors"
import { fmtDateTime } from "../auth/manilaTime"
import { parseManilaDateTimeMs } from "./staffing-calculator"
import {
  operationPolicy,
  archiveAndInvalidateLoadingChecklist,
  getEventManifestLines,
  getStockLinePlannedLoadQty,
  getTripItemDamageSummary,
  mutateOperationsStoreCoordinated,
  readOperationsStore,
  recordOperationsAuditWithRecovery,
  tryAutoCompleteWarehouseDispatch,
  type OpsActor,
} from "./store-core"
import { getStockLinesPendingRelease } from "./store-fulfillment"
import type {
  ArrivalConfirmation,
  CheckpointEvidence,
  DispatchBatchDirection,
  VenueNote,
  DispatchBatchItem,
  DispatchBatchRecord,
  DispatchBatchStage,
  OperationsStoreState,
  WarehouseOrderRequest,
} from "./types"

function archiveReturnChecklist(order: WarehouseOrderRequest) {
  if (!order.returnChecklist) return
  const history = order.returnChecklistHistory ?? []
  const alreadyArchived = history.some(
    (h) =>
      h.submittedAt === order.returnChecklist?.submittedAt &&
      h.submittedByEmail === order.returnChecklist?.submittedByEmail,
  )
  order.returnChecklistHistory = alreadyArchived
    ? history
    : [...history, order.returnChecklist]
  order.returnChecklist = undefined
}

function resolveLoadingLine(draft: OperationsStoreState, order: WarehouseOrderRequest, assetId: string) {
  const eventId = order.eventId
  let line = order.stockLines.find((s) => s.assetId === assetId)
  if (!line) {
    const readyJob = draft.fabricationJobs.find(
      (j) =>
        j.eventId === eventId &&
        j.customItemId === assetId &&
        j.status === "Ready to Load" &&
        j.releasedForLoading,
    )
    if (readyJob) {
      line = {
        assetId: readyJob.customItemId,
        assetCode: `FAB-${readyJob.id.slice(-4).toUpperCase()}`,
        name: `${readyJob.spec.name} (Custom Fabrication)`,
        category: "Custom Fabrication",
        image: readyJob.spec.referenceImages[0] || "/event-manager-images/planning.jpg",
        unit: "unit",
        approvedRequestedQty: readyJob.spec.requestedQty,
        allocatedQty: readyJob.spec.requestedQty,
        deficitQty: 0,
        releasedForLoadQty: readyJob.spec.requestedQty,
        loadedQty: 0,
        loadingVerified: false,
        returnedQty: 0,
        returnCounted: false,
      }
      order.stockLines.push(line)
    }
  }
  return line
}

/**
 * D03 & Checkpoint 1 (DISPATCH LOADING):
 * Ground Crew counts the physical load on each manifest line.
 * If a line is modified after checklist submission, the checklist must be re-verified.
 */
export async function updateManifestLoadedQuantity(
  actor: OpsActor,
  eventId: string,
  assetId: string,
  loadedQty: number,
  notes?: string,
): Promise<{ ok: true; hasShortfall: boolean } | { ok: false; error: string }> {
  let eventLabel = eventId
  const initialOrder = readOperationsStore().orderRequests.find((o) => o.eventId === eventId)
  const initialLine = initialOrder?.stockLines.find((s) => s.assetId === assetId)
  const expectedLoadedQty = initialLine?.loadedQty
  const expectedLoadingCounted = Boolean(initialLine?.loadingCounted)
  const res = await mutateOperationsStoreCoordinated<{ ok: true; hasShortfall: boolean } | { ok: false; error: string }>((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }
    if (actor.role === "Ground Crew" && !matchesAccountRef(
      { accountId: order.teamLeadAccountId, email: order.teamLeadEmail }, actor,
    )) {
      return { ok: false as const, error: "Only the assigned event lead can save these counts." }
    }
    eventLabel = `${order.eventTitle} (${order.eventId})`
    if (order.warehouseClosed) {
      return {
        ok: false,
        error: "Cannot change outbound loaded quantities after Warehouse event accountability is closed.",
      }
    }
    if (order.outboundDeparture) {
      return {
        ok: false,
        error: "Outbound loaded quantities are locked once Warehouse has confirmed Outbound Departure.",
      }
    }

    const line = resolveLoadingLine(draft, order, assetId)
    if (!line) return { ok: false, error: "Manifest line item not found." }

    const planned = getStockLinePlannedLoadQty(line)
    if (planned <= 0) return { ok: false, error: "Warehouse has not released this item for loading." }
    const clamped = Math.max(0, Math.min(planned, loadedQty))
    line.loadedQty = clamped
    line.loadingCounted = true
    line.loadingVerified = clamped === planned
    if (notes !== undefined) line.notes = notes

    // If any line now has a shortfall, invalidate any premature loadingChecklist clearance
    const anyShortfall = order.stockLines.some((s) => {
      const p = getStockLinePlannedLoadQty(s)
      return p > 0 && s.loadedQty < p
    })
    if (anyShortfall) {
      archiveAndInvalidateLoadingChecklist(
        order,
        "Loading checklist invalidated by physical loading count shortfall.",
      )
    }

    return { ok: true as const, hasShortfall: clamped < planned }
  }, {
    policy: operationPolicy("dispatch:manage", "checkpoint", "update manifest loaded quantity", actor),
    targetKey: `manifest-loaded:${eventId}:${assetId}`,
    precondition: (draft) => {
      const ord = draft.orderRequests.find((o) => o.eventId === eventId)
      const ln = ord?.stockLines.find((s) => s.assetId === assetId)
      if (
        expectedLoadedQty !== undefined &&
        ln &&
        (ln.loadedQty !== expectedLoadedQty || Boolean(ln.loadingCounted) !== expectedLoadingCounted)
      ) {
        return {
          ok: false,
          error: "This record has changed. Review it before trying again.",
          superseded: true,
        }
      }
      return { ok: true }
    },
  })
  void eventLabel
  return res as { ok: true } | { ok: false; error: string } as { ok: true; hasShortfall: boolean } | { ok: false; error: string }
}

/**
 * D03 & Scenario 3, 7, 8 — Team Lead submits final Loading Checklist:
 * - Only the currently designated Team Lead for the event can submit.
 * - Any shortfall (`loadedQty < plannedQty`) on any planned line blocks submission and vehicle departure.
 */
function isAuthorizedCheckpointActor(
  actor: OpsActor,
  order: Pick<WarehouseOrderRequest, "teamLeadAccountId" | "teamLeadEmail" | "teamLeadName">,
): { authorized: boolean; isLead: boolean; isWarehouseBackup: boolean } {
  const isLead = matchesAccountRef(
    { accountId: order.teamLeadAccountId, email: order.teamLeadEmail },
    actor,
  )
  const isWarehouseBackup =
    actor.role === "Warehouse Operations Manager" ||
    actor.role === "System Admin"
  return {
    authorized: isLead || isWarehouseBackup,
    isLead,
    isWarehouseBackup,
  }
}

function applyBatchLoadingInDraft(
  draft: OperationsStoreState,
  order: OperationsStoreState["orderRequests"][number],
  batch: DispatchBatchRecord,
  actor: OpsActor,
  now: string,
  options?: {
    counts?: Record<string, number>
    evidence?: CheckpointEvidence
    notes?: string
  },
): { ok: true; alreadyRecorded: boolean } | { ok: false; error: string } {
  const auth = isAuthorizedCheckpointActor(actor, order)
  if (!auth.authorized) {
    return {
      ok: false,
      error: `Only the designated Team Lead (${order.teamLeadName || "Unassigned"}) or authorized Warehouse staff can record loading for this event.`,
    }
  }
  if (order.warehouseClosed) {
    return { ok: false, error: "Event accountability is closed." }
  }
  if (batch.stage === "Cancelled" || batch.deletedAt) {
    return { ok: false, error: "Cancelled batches cannot be marked Loaded." }
  }
  if (batch.loadedAt || batch.stage === "Loaded" || isOutboundBatchDeparted(batch)) {
    return { ok: true, alreadyRecorded: true }
  }
  if (batch.stage !== "Planned" || batch.departedAt) {
    return {
      ok: false,
      error: "Only a planned batch that has not departed can be marked Loaded.",
    }
  }

  const lines = getEventManifestLines(draft, order.eventId)
  if (lines.length === 0) {
    return {
      ok: false,
      error: "No manifest items have been released for loading yet.",
    }
  }
  const legacyBlocked = lines.filter((l) => l.blockedByLegacyReview)
  if (legacyBlocked.length > 0) {
    const detail = legacyBlocked
      .map((l) => `${l.name} (${l.legacyReviewReason || "Verification Required"})`)
      .join("; ")
    return {
      ok: false,
      error: `LOADING SIGN-OFF BLOCKED: Warehouse must complete Verification Required review before loading sign-off can proceed for: ${detail}.`,
    }
  }
  if (
    batch.direction === "outbound" &&
    order.stockLines.some(
      (line) =>
        line.requiresWarehouseRelease &&
        line.allocatedQty > line.releasedForLoadQty,
    )
  ) {
    return {
      ok: false,
      error:
        "Warehouse must release the remaining allocated stock before loading sign-off.",
    }
  }

  const resolvedCounts = new Map<string, number>()
  if (batch.direction === "outbound") {
    for (const item of batch.items) {
      const line = lines.find((l) => l.lineId === item.manifestLineId)
      if (!line) {
        return {
          ok: false,
          error: `Manifest line for ${item.name} not found.`,
        }
      }
      const hasExplicitCounts = options?.counts !== undefined
      const enteredQty = hasExplicitCounts
        ? options.counts![item.manifestLineId]
        : item.plannedQty
      if (
        typeof enteredQty !== "number" ||
        !Number.isInteger(enteredQty) ||
        enteredQty < 0
      ) {
        return {
          ok: false,
          error: `Enter a valid whole-number loaded quantity (0 or more) for "${item.name}".`,
        }
      }
      if (enteredQty < item.plannedQty) {
        return {
          ok: false,
          error: `Shortfall on "${item.name}": ${enteredQty} of ${item.plannedQty} planned entered. Match ${item.plannedQty} or update the truck plan before marking Loaded.`,
        }
      }
      if (enteredQty > item.plannedQty) {
        return {
          ok: false,
          error: `Entered quantity for "${item.name}" (${enteredQty}) exceeds the truck's planned quantity (${item.plannedQty}).`,
        }
      }
      const assignedLoadedQty = (order.dispatchBatches ?? [])
        .filter(
          (other) =>
            other.id !== batch.id &&
            !other.deletedAt &&
            other.stage !== "Cancelled" &&
            other.direction === batch.direction &&
            (other.stage === "Loaded" || isOutboundBatchDeparted(other)),
        )
        .reduce(
          (sum, other) =>
            sum +
            other.items
              .filter((otherItem) => otherItem.manifestLineId === item.manifestLineId)
              .reduce((s, otherItem) => s + otherItem.actualQty, 0),
          0,
        )
      const remainingManifestPlan = Math.max(0, line.plannedQty - assignedLoadedQty)
      if (enteredQty > remainingManifestPlan) {
        return {
          ok: false,
          error: `Insufficient remaining manifest quantity for "${item.name}": ${remainingManifestPlan} available (${assignedLoadedQty} already recorded on other trucks), ${enteredQty} requested.`,
        }
      }
      if (!hasExplicitCounts) {
        if (line.loadedQty <= 0) {
          return {
            ok: false,
            error: `Record Team Lead loading count for "${item.name}" in Event Manifest before marking batch Loaded.`,
          }
        }
        const availableLoaded = Math.max(0, line.loadedQty - assignedLoadedQty)
        if (availableLoaded < item.plannedQty) {
          return {
            ok: false,
            error: `Insufficient loaded quantity for "${item.name}": ${availableLoaded} available, ${item.plannedQty} required.`,
          }
        }
      }
      resolvedCounts.set(item.manifestLineId, enteredQty)
    }

    for (const item of batch.items) {
      const qty = resolvedCounts.get(item.manifestLineId) ?? item.plannedQty
      item.actualQty = qty
    }
    if (options?.counts !== undefined) {
      for (const item of batch.items) {
        const manifest = lines.find((line) => line.lineId === item.manifestLineId)!
        const stockLine = resolveLoadingLine(draft, order, manifest.sourceId)
        if (!stockLine) return { ok: false, error: "Manifest line item not found." }
        const planned = getStockLinePlannedLoadQty(stockLine)
        if (planned <= 0) continue
        const totalBatchLoaded = (order.dispatchBatches ?? [])
          .filter(
            (b) =>
              !b.deletedAt &&
              b.stage !== "Cancelled" &&
              b.direction === "outbound" &&
              (b.id === batch.id || b.stage === "Loaded" || isOutboundBatchDeparted(b)),
          )
          .reduce(
            (sum, b) =>
              sum +
              b.items
                .filter((bi) => bi.manifestLineId === item.manifestLineId)
                .reduce((s, bi) => s + bi.actualQty, 0),
            0,
          )
        stockLine.loadedQty = Math.min(
          planned,
          Math.max(stockLine.loadedQty, totalBatchLoaded),
        )
        stockLine.loadingCounted = true
        stockLine.loadingVerified = stockLine.loadedQty === planned
      }
    }
  } else {
    for (const item of batch.items) {
      const line = lines.find((l) => l.lineId === item.manifestLineId)
      const enteredQty =
        options?.counts !== undefined
          ? options.counts[item.manifestLineId]
          : Math.min(item.plannedQty, line?.returnedQty ?? 0)
      if (
        typeof enteredQty !== "number" ||
        !Number.isInteger(enteredQty) ||
        enteredQty < 0 ||
        enteredQty > item.plannedQty
      ) {
        return {
          ok: false,
          error: `Enter a valid whole-number loaded quantity (0 to ${item.plannedQty}) for "${item.name}".`,
        }
      }
      resolvedCounts.set(item.manifestLineId, enteredQty)
    }
    for (const item of batch.items) {
      item.actualQty = resolvedCounts.get(item.manifestLineId) ?? item.actualQty
    }
  }

  batch.stage = "Loaded"
  batch.loadedAt = batch.loadedAt || now
  batch.loadedByEmail = batch.loadedByEmail ?? actor.email.toLowerCase()
  batch.loadedByName = batch.loadedByName ?? actor.name
  batch.updatedAt = now

  if (batch.direction === "outbound" && !order.loadingChecklist) {
    const updatedLines = getEventManifestLines(draft, order.eventId)
    const hasShortfall = updatedLines.some((l) => l.loadedQty < l.plannedQty)
    if (!hasShortfall) {
      const submission = {
        location: options?.evidence?.location,
        submittedByEmail: actor.email.toLowerCase(),
        submittedByName: actor.name,
        submittedAt: now,
        notes:
          options?.notes?.trim() ||
          "All planned manifest items physically counted and verified at full quantity.",
      }
      order.loadingChecklist = submission
      void v51ContractApis.submitLoadingChecklist(order.eventId, submission)
    }
  }

  return { ok: true, alreadyRecorded: false }
}

export async function scheduleWarehouseLoading(actor: OpsActor, eventId: string, localDateTime: string) {
  if (actor.role !== "Warehouse Operations Manager" && actor.role !== "System Admin") {
    return { ok: false as const, error: "Only Warehouse can schedule loading." }
  }
  const scheduledMs = parseManilaDateTimeMs(localDateTime)
  if (scheduledMs === null) {
    return { ok: false as const, error: "Enter a valid warehouse loading date and time." }
  }
  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((item) => item.eventId === eventId)
    if (!order || order.warehouseClosed) {
      return { ok: false as const, error: "This event is unavailable for loading scheduling." }
    }
    const eventStartMs =
      parseManilaDateTimeMs(order.startDateTime) ??
      (Number.isFinite(Date.parse(order.startDateTime))
        ? Date.parse(order.startDateTime)
        : null)
    if (eventStartMs !== null && scheduledMs > eventStartMs) {
      return { ok: false as const, error: "Warehouse loading time cannot be after the scheduled event start." }
    }
    order.scheduledWarehouseLoadingAt = new Date(scheduledMs).toISOString()
    return { ok: true as const }
  }, { policy: operationPolicy("dispatch:manage", "management", "schedule warehouse loading", actor) })
}

export function getScheduledLoadingLock(
  state: OperationsStoreState,
  order: WarehouseOrderRequest,
  now = Date.now(),
): string | null {
  if (!order.scheduledWarehouseLoadingAt) return null
  const scheduledMs = Date.parse(order.scheduledWarehouseLoadingAt)
  if (!Number.isFinite(scheduledMs)) return "Waiting for Warehouse to set a valid loading time"
  if (!qualityInspectionEnabled && now < scheduledMs) return `Opens ${fmtDateTime(scheduledMs)} (Manila time)`

  const readyBuilds = new Set(
    state.fabricationJobs
      .filter((job) => job.eventId === order.eventId && job.status === "Ready to Load" && job.releasedForLoading)
      .map((job) => job.customItemId),
  )
  if (order.customSpecs.some((spec) => !readyBuilds.has(spec.id))) {
    return "Opens after Warehouse approves and releases production for loading"
  }
  if (getStockLinesPendingRelease(order).length || !getEventManifestLines(state, order.eventId).length) {
    return "Waiting for Warehouse to release the manifest"
  }
  return null
}

export async function submitFinalLoadingChecklist(
  actor: OpsActor,
  eventId: string,
  notes: string,
  evidence?: CheckpointEvidence,
  batchId?: string,
  counts?: Record<string, number>,
): Promise<{ ok: true; alreadyRecorded?: boolean } | { ok: false; error: string }> {
  return withOperationsAndAuthLocks(async (ctx) => {
    let eventLabel = eventId
    let onBehalfOfGroundCrew = false
    let newlyRecorded = false
    const operationId = batchId ? `gc-load-check:${eventId}:${batchId}` : `gc-load-check:${eventId}`
    const txTime = new Date().toISOString()
    const res = await mutateOperationsStoreCoordinated<{ ok: true; alreadyRecorded: boolean } | { ok: false; error: string }>((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === eventId)
    if (!order) return { ok: false as const, error: "Event Order Request not found." }
    eventLabel = `${order.eventTitle} (${order.eventId})`

    const auth = isAuthorizedCheckpointActor(actor, order)
    if (!auth.authorized) {
      return {
        ok: false,
        error: `Only the designated Team Lead (${order.teamLeadName || "Unassigned"}) or authorized Warehouse staff can submit the final Loading Checklist for this event.`,
      }
    }
    onBehalfOfGroundCrew = auth.isWarehouseBackup && !auth.isLead
    if (!auth.isWarehouseBackup) {
      const loadingLock = getScheduledLoadingLock(draft, order)
      if (loadingLock) return { ok: false, error: loadingLock }
    }
    const now = new Date().toISOString()
    if (batchId) {
      const batch = (order.dispatchBatches ?? []).find(
        (b) => b.id === batchId && !b.deletedAt && b.stage !== "Cancelled",
      )
      if (!batch) {
        return { ok: false, error: "Selected dispatch batch not found." }
      }
      if (batch.direction !== "outbound") {
        return { ok: false, error: "Only outbound batches can be marked loaded here." }
      }
      if (batch.loadedAt || batch.stage === "Loaded" || isOutboundBatchDeparted(batch)) {
        return { ok: true as const, alreadyRecorded: true }
      }
      if (counts) {
        if (!batch.items.length || batch.items.length !== Object.keys(counts).length ||
            batch.items.some(item => counts[item.manifestLineId] !== item.plannedQty)) {
          return { ok: false, error: "Truck plan changed. Review the items again." }
        }
        return applyBatchLoadingInDraft(draft, order, batch, actor, now, { counts, evidence, notes })
      }
      const lines = getEventManifestLines(draft, eventId)
      const shortfalls = lines.filter((l) => l.loadedQty < l.plannedQty)
      if (shortfalls.length > 0) {
        const detail = shortfalls
          .map((s) => `${s.name} (${s.loadedQty}/${s.plannedQty} loaded, shortfall of ${s.shortfallQty})`)
          .join("; ")
        return {
          ok: false,
          error: `DISPATCH BLOCKED (D03): Vehicle cannot be cleared to leave while planned quantities have shortfalls: ${detail}. Resolve the shortfall with Warehouse and recheck the line.`,
        }
      }
      return applyBatchLoadingInDraft(draft, order, batch, actor, now, {
        evidence,
        notes,
      })
    }

    const lines = getEventManifestLines(draft, eventId)
    if (lines.length === 0) {
      return {
        ok: false,
        error: "No manifest items have been released for loading yet.",
      }
    }

    const legacyBlocked = lines.filter((l) => l.blockedByLegacyReview)
    if (legacyBlocked.length > 0) {
      const detail = legacyBlocked
        .map((l) => `${l.name} (${l.legacyReviewReason || "Verification Required"})`)
        .join("; ")
      return {
        ok: false,
        error: `LOADING SIGN-OFF BLOCKED: Warehouse must complete Verification Required review before loading sign-off can proceed for: ${detail}.`,
      }
    }

    if (order.stockLines.some((line) => line.requiresWarehouseRelease && line.allocatedQty > line.releasedForLoadQty)) {
      return { ok: false, error: "Warehouse must release the remaining allocated stock before loading sign-off." }
    }

    const shortfalls = lines.filter((l) => l.loadedQty < l.plannedQty)
    if (shortfalls.length > 0) {
      const detail = shortfalls
        .map((s) => `${s.name} (${s.loadedQty}/${s.plannedQty} loaded, shortfall of ${s.shortfallQty})`)
        .join("; ")
      return {
        ok: false,
        error: `DISPATCH BLOCKED (D03): Vehicle cannot be cleared to leave while planned quantities have shortfalls: ${detail}. Resolve the shortfall with Warehouse and recheck the line.`,
      }
    }

    if (order.loadingChecklist) {
      return { ok: true as const, alreadyRecorded: true }
    }

    const submission = {
      location: evidence?.location,
      submittedByEmail: actor.email.toLowerCase(),
      submittedByName: actor.name,
      submittedAt: now,
      notes: notes.trim() || "All planned manifest items physically counted and verified at full quantity.",
    }
    order.loadingChecklist = submission

      void v51ContractApis.submitLoadingChecklist(eventId, submission)
      newlyRecorded = true
      return { ok: true as const, alreadyRecorded: false }
    }, {
      operationId,
      policy: operationPolicy("dispatch:manage", "checkpoint", "submit final loading checklist", actor),
      onPersistedAudit: () =>
        newlyRecorded
          ? {
              operationId,
              actor,
              fallbackRole: onBehalfOfGroundCrew ? "Warehouse Operations Manager" : "Ground Crew",
              action: "Loading checklist submitted",
              target: { type: "order", id: eventId, label: eventLabel },
              description: batchId
                ? `Submitted loading verification for batch ${batchId} (${eventLabel})${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`
                : `Submitted final dispatch loading checklist for ${eventLabel}${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`,
              createdAt: txTime,
            }
          : null,
    }, ctx)
    if (res.ok && (res as { savedToStorage?: boolean }).savedToStorage !== false && !res.alreadyRecorded) {
      const auditRes = await recordOperationsAuditWithRecovery({
        operationId,
        actor,
        fallbackRole: onBehalfOfGroundCrew ? "Warehouse Operations Manager" : "Ground Crew",
        action: "Loading checklist submitted",
        target: { type: "order", id: eventId, label: eventLabel },
        description: batchId
          ? `Submitted loading verification for batch ${batchId} (${eventLabel})${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`
          : `Submitted final dispatch loading checklist for ${eventLabel}${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`,
        createdAt: txTime,
      }, ctx)
      if (!auditRes.ok) {
        return { ok: false, error: auditRes.error }
      }
    }
    return res as { ok: true; alreadyRecorded?: boolean } | { ok: false; error: string }
  })
}

/**
 * D03 & Scenario 3 — Event Team Lead confirms Outbound Departure:
 * - Authorized ONLY for the designated Event Team Lead.
 * - Enforces Loading Checklist, non-empty manifest, full loaded quantities, and verification gates.
 * - Idempotent: repeated confirmations preserve the existing departure confirmation and never re-decrement allocated
 *   stock or re-increment dispatched stock.
 */
type PlannedInventoryTransfer = {
  stockLine: OperationsStoreState["orderRequests"][number]["stockLines"][number]
  inv: OperationsStoreState["inventory"][number]
  alreadyTransferred: number
  transferQty: number
}

function applyPlannedOutboundTransfers(transfers: PlannedInventoryTransfer[]) {
  for (const { stockLine, inv, alreadyTransferred, transferQty } of transfers) {
    if (transferQty <= 0) continue
    inv.allocatedStock -= transferQty
    inv.dispatchedStock += transferQty
    inv.availableStock = Math.max(
      0,
      inv.totalStock - inv.allocatedStock - inv.dispatchedStock - inv.damagedCount - inv.missingCount,
    )
    stockLine.dispatchedQty = alreadyTransferred + transferQty
  }
}

function isOutboundBatchDeparted(batch: DispatchBatchRecord): boolean {
  return Boolean(
    batch.departedAt ||
    batch.stage === "Outbound in transit" ||
    batch.stage === "In Transit" ||
    batch.stage === "Delivered" ||
    batch.stage === "Return loading" ||
    batch.stage === "Return in transit" ||
    batch.stage === "Returned",
  )
}

function verifyOutboundBatchLoading(
  order: OperationsStoreState["orderRequests"][number],
  batch: DispatchBatchRecord,
  lines: ReturnType<typeof getEventManifestLines>,
): { ok: false; error: string } | { ok: true } {
  for (const item of batch.items) {
    const line = lines.find((l) => l.lineId === item.manifestLineId)
    if (!line) return { ok: false, error: `Manifest line for ${item.name} not found.` }
    if (line.blockedByLegacyReview) {
      return {
        ok: false,
        error: `Item "${item.name}" is blocked by unresolved Warehouse Migration Review.`,
      }
    }
    if (line.loadedQty <= 0) {
      return {
        ok: false,
        error: `Record Team Lead loading count for "${item.name}" in Event Manifest before marking batch Loaded.`,
      }
    }
    const assignedLoadedQty = (order.dispatchBatches ?? [])
      .filter(
        (other) =>
          other.id !== batch.id &&
          !other.deletedAt &&
          other.direction === batch.direction &&
          (other.stage === "Loaded" || isOutboundBatchDeparted(other)),
      )
      .reduce(
        (sum, other) =>
          sum +
          other.items
            .filter((otherItem) => otherItem.manifestLineId === item.manifestLineId)
            .reduce((s, otherItem) => s + otherItem.actualQty, 0),
        0,
      )
    const availableLoaded = Math.max(0, line.loadedQty - assignedLoadedQty)
    if (availableLoaded < item.plannedQty) {
      return {
        ok: false,
        error: `Insufficient loaded quantity for "${item.name}": ${availableLoaded} available, ${item.plannedQty} required.`,
      }
    }
  }
  return { ok: true }
}

function planOutboundBatchTransfers(
  draft: OperationsStoreState,
  order: OperationsStoreState["orderRequests"][number],
  batch: DispatchBatchRecord,
): { ok: true; transfers: PlannedInventoryTransfer[] } | { ok: false; error: string } {
  if (batch.stockTransferredAt || order.outboundDeparture) {
    return { ok: true, transfers: [] }
  }
  const plannedByAsset = new Map<string, PlannedInventoryTransfer>()
  for (const item of batch.items) {
    if (item.kind === "Custom Fabrication") continue
    const stockLine = order.stockLines.find(
      (l) => l.assetId === (item.assetId ?? item.manifestLineId),
    )
    if (!stockLine) {
      return {
        ok: false,
        error: `Order stock line for "${item.name}" was not found.`,
      }
    }
    const inv = draft.inventory.find((i) => i.assetId === stockLine.assetId)
    if (!inv) {
      return {
        ok: false,
        error: `Inventory asset "${item.name}" was not found.`,
      }
    }
    const existing = plannedByAsset.get(stockLine.assetId)
    const transferQty = (existing?.transferQty ?? 0) + item.plannedQty
    const alreadyTransferred = stockLine.dispatchedQty ?? 0
    const remainingLoaded = Math.max(0, stockLine.loadedQty - alreadyTransferred)
    if (transferQty > 0) {
      if (remainingLoaded < transferQty) {
        return {
          ok: false,
          error: `Insufficient transferable loaded quantity for "${item.name}": ${remainingLoaded} available, ${transferQty} required.`,
        }
      }
      if (inv.allocatedStock < transferQty) {
        return {
          ok: false,
          error: `Insufficient allocated stock for "${item.name}": ${inv.allocatedStock} available, ${transferQty} required.`,
        }
      }
      plannedByAsset.set(stockLine.assetId, {
        stockLine,
        inv,
        alreadyTransferred,
        transferQty,
      })
    }
  }
  return { ok: true, transfers: Array.from(plannedByAsset.values()) }
}

function transitionOutboundBatchToTransit(
  draft: OperationsStoreState,
  order: OperationsStoreState["orderRequests"][number],
  batch: DispatchBatchRecord,
  lines: ReturnType<typeof getEventManifestLines>,
  now: string,
  actor?: OpsActor,
): { ok: true; alreadyConfirmed?: boolean; alreadyRecorded?: boolean } | { ok: false; error: string } {
  if (isOutboundBatchDeparted(batch)) {
    return { ok: true, alreadyConfirmed: true, alreadyRecorded: true }
  }
  const check = verifyOutboundBatchLoading(order, batch, lines)
  if (!check.ok) return check
  const transferPlan = planOutboundBatchTransfers(draft, order, batch)
  if (!transferPlan.ok) return transferPlan

  for (const item of batch.items) {
    item.actualQty = item.plannedQty
  }
  applyPlannedOutboundTransfers(transferPlan.transfers)
  if (!batch.stockTransferredAt) {
    batch.stockTransferredAt = now
  }
  batch.stage = "Outbound in transit"
  batch.departedAt = batch.departedAt || now
  if (actor) {
    batch.departedByEmail = batch.departedByEmail ?? actor.email.toLowerCase()
    batch.departedByName = batch.departedByName ?? actor.name
  }
  batch.updatedAt = now
  return { ok: true, alreadyConfirmed: false, alreadyRecorded: false }
}

export type EventOutboundDepartureState = {
  hasActiveOutboundBatches: boolean
  departedCount: number
  totalOutbound: number
  allDeparted: boolean
  partiallyDeparted: boolean
  departedAt?: string
  progressLabel?: string
}

export function getEventOutboundDepartureState(
  order: Pick<WarehouseOrderRequest, "dispatchBatches" | "outboundDeparture">,
): EventOutboundDepartureState {
  const activeOutbound = (order.dispatchBatches ?? []).filter(
    (item) =>
      !item.deletedAt &&
      item.stage !== "Cancelled" &&
      item.direction === "outbound",
  )
  if (activeOutbound.length === 0) {
    return {
      hasActiveOutboundBatches: false,
      departedCount: 0,
      totalOutbound: 0,
      allDeparted: Boolean(order.outboundDeparture),
      partiallyDeparted: false,
      departedAt: order.outboundDeparture?.confirmedAt,
    }
  }
  const departedOutbound = activeOutbound.filter((item) =>
    isOutboundBatchDeparted(item),
  )
  const departedTimes = departedOutbound
    .map((item) => item.departedAt ?? item.updatedAt)
    .filter((time): time is string => Boolean(time))
    .sort()
  const totalOutbound = activeOutbound.length
  const departedCount = departedOutbound.length
  const allDeparted = departedCount === totalOutbound
  return {
    hasActiveOutboundBatches: true,
    departedCount,
    totalOutbound,
    allDeparted,
    partiallyDeparted: departedCount > 0 && !allDeparted,
    departedAt: allDeparted
      ? (order.outboundDeparture?.confirmedAt ??
        departedTimes[departedTimes.length - 1])
      : undefined,
    progressLabel: `${departedCount} of ${totalOutbound} ${totalOutbound === 1 ? "truck" : "trucks"
      } dispatched`,
  }
}

export async function confirmOutboundDeparture(
  actor: OpsActor,
  eventId: string,
  payload: { vehiclePlate: string; driverName: string; notes: string; batchId?: string },
): Promise<
  | { ok: true; alreadyConfirmed?: boolean; batchId?: string }
  | { ok: false; error: string }
> {
  return withOperationsAndAuthLocks(async (ctx) => {
    let eventLabel = eventId
    let newlyConfirmed = false
    const txTime = new Date().toISOString()
    const departureOpId = payload.batchId
      ? `outbound-departure:${eventId}:${payload.batchId}`
      : `outbound-departure:${eventId}`
    const res = await mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === eventId)
    if (!order) return { ok: false as const, error: "Event Order Request not found." }
    eventLabel = `${order.eventTitle} (${order.eventId})`

    const auth = isAuthorizedCheckpointActor(actor, order)
    if (!auth.authorized) {
      return {
        ok: false,
        error: `Only the designated Team Lead (${order.teamLeadName || "Unassigned"}) or authorized Warehouse staff can confirm outbound departure for this event.`,
      }
    }

    if (order.warehouseClosed) {
      return {
        ok: false,
        error: "Cannot confirm outbound departure: event accountability is already closed.",
      }
    }

    if (payload.batchId) {
      const targetBatch = (order.dispatchBatches ?? []).find(
        (b) => b.id === payload.batchId && !b.deletedAt,
      )
      if (!targetBatch) {
        return { ok: false, error: "Selected dispatch batch not found." }
      }
      if (targetBatch.direction !== "outbound") {
        return { ok: false, error: "Only outbound batches can be dispatched." }
      }
      if (targetBatch.stage === "Cancelled") {
        return { ok: false, error: "Cancelled batches cannot be dispatched." }
      }
      if (isOutboundBatchDeparted(targetBatch)) {
        return { ok: true as const, alreadyConfirmed: true, alreadyRecorded: true, batchId: targetBatch.id }
      }
      if (!order.loadingChecklist) {
        return {
          ok: false,
          error: "Cannot confirm outbound departure: Team Lead must submit the final Loading Checklist with zero shortfalls first.",
        }
      }
      const lines = getEventManifestLines(draft, eventId)
      if (lines.length === 0) {
        return {
          ok: false,
          error: "Cannot confirm outbound departure: no manifest items have been released for loading yet.",
        }
      }
      const legacyBlocked = lines.filter((l) => l.blockedByLegacyReview)
      if (legacyBlocked.length > 0) {
        const detail = legacyBlocked
          .map((l) => `${l.name} (${l.legacyReviewReason || "Verification Required"})`)
          .join("; ")
        return {
          ok: false,
          error: `DISPATCH BLOCKED: Warehouse must complete Verification Required review before outbound departure can be confirmed for: ${detail}.`,
        }
      }
      if (order.stockLines.some((line) => line.requiresWarehouseRelease && line.allocatedQty > line.releasedForLoadQty)) {
        return { ok: false, error: "Warehouse must release the remaining allocated stock before departure." }
      }
      const shortfalls = lines.filter((l) => l.loadedQty < l.plannedQty)
      if (shortfalls.length > 0) {
        return {
          ok: false,
          error: "Cannot confirm outbound departure: one or more manifest lines have a physical loading shortfall.",
        }
      }
      const now = new Date().toISOString()
      const transition = transitionOutboundBatchToTransit(draft, order, targetBatch, lines, now, actor)
      if (!transition.ok) return transition
      return {
        ok: true as const,
        alreadyConfirmed: transition.alreadyConfirmed,
        alreadyRecorded: transition.alreadyRecorded,
        batchId: targetBatch.id,
      }
    }

    if (order.outboundDeparture) {
      return { ok: true, alreadyConfirmed: true, alreadyRecorded: true }
    }

    if (!order.loadingChecklist) {
      return {
        ok: false,
        error: "Cannot confirm outbound departure: Team Lead must submit the final Loading Checklist with zero shortfalls first.",
      }
    }

    const lines = getEventManifestLines(draft, eventId)
    if (lines.length === 0) {
      return {
        ok: false,
        error: "Cannot confirm outbound departure: no manifest items have been released for loading yet.",
      }
    }

    const legacyBlocked = lines.filter((l) => l.blockedByLegacyReview)
    if (legacyBlocked.length > 0) {
      const detail = legacyBlocked
        .map((l) => `${l.name} (${l.legacyReviewReason || "Verification Required"})`)
        .join("; ")
      return {
        ok: false,
        error: `DISPATCH BLOCKED: Warehouse must complete Verification Required review before outbound departure can be confirmed for: ${detail}.`,
      }
    }

    if (order.stockLines.some((line) => line.requiresWarehouseRelease && line.allocatedQty > line.releasedForLoadQty)) {
      return { ok: false, error: "Warehouse must release the remaining allocated stock before departure." }
    }

    const shortfalls = lines.filter((l) => l.loadedQty < l.plannedQty)
    if (shortfalls.length > 0) {
      return {
        ok: false,
        error: "Cannot confirm outbound departure: one or more manifest lines have a physical loading shortfall.",
      }
    }

    // Validate all un-transferred stock lines before mutating any state
    const plannedTransfers: PlannedInventoryTransfer[] = []
    for (const line of order.stockLines) {
      // Custom builds are tracked on the event manifest, outside catalog inventory.
      if (line.category === "Custom Fabrication") continue
      const alreadyTransferred = line.dispatchedQty ?? 0
      const remainingToTransfer = Math.max(0, line.loadedQty - alreadyTransferred)
      if (remainingToTransfer > 0) {
        const inv = draft.inventory.find((i) => i.assetId === line.assetId)
        if (!inv) {
          return {
            ok: false,
            error: `Cannot confirm outbound departure: inventory asset "${line.name}" was not found.`,
          }
        }
        if (inv.allocatedStock < remainingToTransfer) {
          return {
            ok: false,
            error: `Cannot confirm outbound departure: insufficient allocated stock for "${line.name}" (${inv.allocatedStock} available, ${remainingToTransfer} required).`,
          }
        }
        plannedTransfers.push({
          stockLine: line,
          inv,
          alreadyTransferred,
          transferQty: remainingToTransfer,
        })
      }
    }

    const departure = {
      confirmedByEmail: actor.email,
      confirmedByName: actor.name,
      confirmedAt: new Date().toISOString(),
      vehiclePlate: payload.vehiclePlate.trim() || "NGA-4821 (Lumière Box Truck 02)",
      driverName: payload.driverName.trim() || "R. Santos",
      notes: payload.notes.trim() || "Vehicle cleared and departed warehouse after full manifest verification.",
    }
    order.outboundDeparture = departure

    applyPlannedOutboundTransfers(plannedTransfers)

      void oldSystemApis.dispatch.dispatchAssets(eventId, departure.notes)
      void v51ContractApis.confirmOutboundDeparture(eventId, departure)
      newlyConfirmed = true
      return { ok: true as const, alreadyConfirmed: false }
    }, {
      operationId: departureOpId,
      policy: operationPolicy("dispatch:manage", "checkpoint", "confirm outbound departure", actor),
      onPersistedAudit: () =>
        newlyConfirmed
          ? {
              operationId: departureOpId,
              actor,
              fallbackRole: "Ground Crew",
              action: "Dispatch batch stage updated",
              target: { type: "order", id: eventId, label: eventLabel },
              description: payload.batchId
                ? `Confirmed outbound departure for batch ${payload.batchId} (${eventLabel}).`
                : `Confirmed outbound departure for ${eventLabel}.`,
              createdAt: txTime,
            }
          : null,
    }, ctx)
    if (res.ok && (res as { savedToStorage?: boolean }).savedToStorage !== false && !res.alreadyConfirmed) {
      const auditOpId = res.batchId
        ? `outbound-departure:${eventId}:${res.batchId}`
        : `outbound-departure:${eventId}`
      const auditRes = await recordOperationsAuditWithRecovery({
        operationId: auditOpId,
        actor,
        fallbackRole: "Ground Crew",
        action: "Dispatch batch stage updated",
        target: { type: "order", id: eventId, label: eventLabel },
        description: res.batchId
          ? `Confirmed outbound departure for batch ${res.batchId} (${eventLabel}).`
          : `Confirmed outbound departure for ${eventLabel}.`,
        createdAt: txTime,
      }, ctx)
      if (!auditRes.ok) {
        return { ok: false, error: auditRes.error }
      }
    }
    return res as
    | { ok: true; alreadyConfirmed?: boolean; alreadyRecorded?: boolean; batchId?: string }
    | { ok: false; error: string }
  })
}

/**
 * Checkpoint 2 (VENUE ARRIVAL) & Checkpoint 4 (WAREHOUSE ARRIVAL) — Scenario 7 & 8:
 * - Requires the currently designated Team Lead for the event.
 * - Requires a mandatory checkpoint photo taken at the venue or warehouse.
 * - Stored distinctly from after-shift work photos and damage report photos.
 */
function applyBatchVenueArrival(
  order: OperationsStoreState["orderRequests"][number],
  batch: DispatchBatchRecord,
  record: ArrivalConfirmation,
  actor: OpsActor,
  now: string,
) {
  batch.venueArrival = record
  batch.stage = "Delivered"
  batch.deliveredAt = batch.deliveredAt || now
  batch.deliveredByEmail = batch.deliveredByEmail ?? actor.email.toLowerCase()
  batch.deliveredByName = batch.deliveredByName ?? actor.name
  batch.updatedAt = now

  const activeOutbound = (order.dispatchBatches ?? []).filter(
    (b) => b.direction === "outbound" && !b.deletedAt && b.stage !== "Cancelled",
  )
  const allArrived =
    activeOutbound.length > 0 &&
    activeOutbound.every(
      (b) => Boolean(b.venueArrival) || b.stage === "Delivered" || isBatchReturnPhase(b),
    )
  if (allArrived && !order.venueArrival) {
    order.venueArrival = record
  }
}

// Arrival flags are reminders for pull-out, separate from Warehouse incidents.
export async function saveVenueNote(
  actor: OpsActor,
  eventId: string,
  target: Pick<VenueNote, "batchId" | "lineId">,
  note?: Omit<VenueNote, "batchId" | "lineId">,
) {
  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find(o => o.eventId === eventId)
    if (!order || order.warehouseClosed || !isAuthorizedCheckpointActor(actor, order).isLead)
      return { ok: false, error: "Only the current Event Lead can change arrival notes." }
    const trucks = order.dispatchBatches?.filter(b => b.direction === "outbound" && !b.deletedAt && b.stage !== "Cancelled") ?? []
    const truck = trucks.find(b => b.id === target.batchId)
    const item = truck?.items.find(i => i.manifestLineId === target.lineId)
    if (target.batchId
      ? !truck || !item || truck.venueArrival || !["Outbound in transit", "In Transit"].includes(truck.stage)
      : trucks.length || order.venueArrival || order.postEventPullOut)
      return { ok: false, error: "This arrival can no longer be edited." }
    if (note && (!note.note.trim() || !Number.isInteger(note.quantity) || note.quantity < 1 ||
        (item && note.quantity > (item.actualQty || item.plannedQty)) || note.photoUrls.length > 3))
      return { ok: false, error: "Check the quantity, note and photos." }
    const notes = (order.venueNotes ?? []).filter(n => n.batchId !== target.batchId || n.lineId !== target.lineId)
    if (note) notes.push({ ...note, ...target })
    order.venueNotes = notes
    return { ok: true }
  }, {
    rollbackOnStorageFailure: true,
    policy: operationPolicy("dispatch:manage", "checkpoint", "save venue note", actor),
  })
}

export async function submitArrivalCheckpoint(
  actor: OpsActor,
  payload: {
    eventId: string
    batchId?: string
    checkpoint: "Venue Arrival" | "Warehouse Arrival"
    location?: CheckpointEvidence["location"]
    photoUrls?: string[]
    photoUrl: string
    notes: string
  },
): Promise<{ ok: true; alreadyRecorded?: boolean } | { ok: false; error: string }> {
  if (!payload.photoUrl.trim()) {
    return {
      ok: false,
      error: `A photo taken at the ${payload.checkpoint === "Venue Arrival" ? "venue" : "warehouse"} is required to confirm ${payload.checkpoint}.`,
    }
  }

  return withOperationsAndAuthLocks(async (ctx) => {
    let eventLabel = payload.eventId
    let onBehalfOfGroundCrew = false
    let newlyRecorded = false
    const operationId = `arrival-${payload.checkpoint === "Venue Arrival" ? "venue" : "warehouse"}:${payload.eventId}:${payload.batchId ?? "order"}`
    const txTime = new Date().toISOString()
    let res: { ok: true; alreadyRecorded?: boolean; savedToStorage?: boolean } | { ok: false; error: string }
    try {
      res = await mutateOperationsStoreCoordinated(
        (draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false as const, error: "Event Order Request not found." }
    eventLabel = `${order.eventTitle} (${order.eventId})`

    const auth = isAuthorizedCheckpointActor(actor, order)
    if (!auth.authorized) {
      return {
        ok: false,
        error: `Only the currently designated Team Lead (${order.teamLeadName || "Unassigned"}) or authorized Warehouse staff can submit ${payload.checkpoint} confirmation.`,
      }
    }
    onBehalfOfGroundCrew = auth.isWarehouseBackup && !auth.isLead

    const now = new Date().toISOString()
    const record: ArrivalConfirmation = {
      location: payload.location,
      photoUrls: payload.photoUrls,
      checkpoint: payload.checkpoint,
      photoUrl: payload.photoUrl.trim(),
      notes:
        payload.notes.trim() ||
        `Confirmed ${payload.checkpoint} with timestamped location photo.`,
      submittedByEmail: actor.email.toLowerCase(),
      submittedByName: actor.name,
      submittedAt: now,
      ...(onBehalfOfGroundCrew ? { recordedOnBehalfOf: "Ground Crew" as const } : {}),
    }

    if (payload.batchId) {
      const batch = (order.dispatchBatches ?? []).find(
        (b) => b.id === payload.batchId && !b.deletedAt && b.stage !== "Cancelled",
      )
      if (!batch) {
        return { ok: false, error: "Selected dispatch batch not found." }
      }
      if (payload.checkpoint === "Venue Arrival") {
        if (batch.direction !== "outbound") {
          return { ok: false, error: "Only outbound batches can record Venue Arrival." }
        }
        if (batch.venueArrival || batch.stage === "Delivered" || isBatchReturnPhase(batch)) {
          return { ok: true as const, alreadyRecorded: true }
        }
        const departureState = getEventOutboundDepartureState(order)
        if (!departureState.allDeparted) {
          return {
            ok: false,
            error: departureState.hasActiveOutboundBatches
              ? `All active outbound trucks must depart before confirming Venue Arrival (${departureState.progressLabel}).`
              : "Outbound departure must be confirmed before Venue Arrival.",
          }
        }
        if (!isOutboundBatchDeparted(batch)) {
          return {
            ok: false,
            error: `Batch ${batch.id} must depart the warehouse before confirming Venue Arrival.`,
          }
        }
        applyBatchVenueArrival(order, batch, record, actor, now)
      } else {
        if (batch.warehouseArrival || batch.stage === "Returned") {
          return { ok: true as const, alreadyRecorded: true }
        }
        const canArriveWarehouse =
          batch.stage === "Return loading" ||
          batch.stage === "Return in transit" ||
          (batch.direction === "return" && (batch.stage === "Loaded" || batch.stage === "In Transit"))
        if (!canArriveWarehouse) {
          return {
            ok: false,
            error: `Batch ${batch.id} must start return loading or transit before confirming Warehouse Arrival.`,
          }
        }
        batch.warehouseArrival = record
        if (batch.stage === "Return loading" || (batch.direction === "return" && batch.stage === "Loaded")) {
          batch.stage = "Return in transit"
          batch.returnDepartedAt = batch.returnDepartedAt || now
          batch.returnDepartedByEmail = actor.email.toLowerCase()
          batch.returnDepartedByName = actor.name
        }
        batch.updatedAt = now

        const activeBatches = (order.dispatchBatches ?? []).filter(
          (b) => !b.deletedAt && b.stage !== "Cancelled",
        )
        const allReturnedToWarehouse =
          activeBatches.length > 0 &&
          activeBatches.every((b) => Boolean(b.warehouseArrival) || b.stage === "Returned")
        if (allReturnedToWarehouse && !order.warehouseArrival) {
          order.warehouseArrival = record
        }
      }
      void v51ContractApis.submitArrivalConfirmation(payload.eventId, record)
      return { ok: true as const, alreadyRecorded: false }
    }

    if (payload.checkpoint === "Venue Arrival") {
      if (order.venueArrival) {
        return { ok: true as const, alreadyRecorded: true }
      }
      const departureState = getEventOutboundDepartureState(order)
      if (!departureState.allDeparted) {
        return {
          ok: false,
          error: departureState.hasActiveOutboundBatches
            ? `All active outbound trucks must depart before confirming Venue Arrival (${departureState.progressLabel}).`
            : "Outbound departure must be confirmed before Venue Arrival.",
        }
      }
      order.venueArrival = record
    } else {
      if (order.warehouseArrival) {
        return { ok: true as const, alreadyRecorded: true }
      }
      order.warehouseArrival = record
    }

    void v51ContractApis.submitArrivalConfirmation(payload.eventId, record)
      newlyRecorded = true
      return { ok: true as const, alreadyRecorded: false }
    },
        {
          operationId,
          rollbackOnStorageFailure: payload.checkpoint === "Venue Arrival",
          policy: operationPolicy("dispatch:manage", "checkpoint", "submit arrival checkpoint", actor),
          onPersistedAudit: () =>
            newlyRecorded
              ? {
                  operationId,
                  actor,
                  fallbackRole: onBehalfOfGroundCrew ? "Warehouse Operations Manager" : "Ground Crew",
                  action: payload.checkpoint === "Venue Arrival" ? "Venue arrival confirmed" : "Warehouse arrival confirmed",
                  target: { type: "order", id: payload.eventId, label: eventLabel },
                  description: payload.batchId
                    ? `Confirmed ${payload.checkpoint} for batch ${payload.batchId} (${eventLabel})${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`
                    : `Confirmed ${payload.checkpoint} for ${eventLabel}${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`,
                  createdAt: txTime,
                }
              : null,
        },
        ctx,
      )
    } catch {
      return {
        ok: false,
        error:
          "Could not save Venue Arrival to browser storage. Try fewer or smaller photos and click Save again.",
      }
    }
    if (res.ok && res.savedToStorage !== false && !res.alreadyRecorded) {
      const auditRes = await recordOperationsAuditWithRecovery({
        operationId,
        actor,
        fallbackRole: onBehalfOfGroundCrew ? "Warehouse Operations Manager" : "Ground Crew",
        action: payload.checkpoint === "Venue Arrival" ? "Venue arrival confirmed" : "Warehouse arrival confirmed",
        target: { type: "order", id: payload.eventId, label: eventLabel },
        description: payload.batchId
          ? `Confirmed ${payload.checkpoint} for batch ${payload.batchId} (${eventLabel})${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`
          : `Confirmed ${payload.checkpoint} for ${eventLabel}${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`,
        createdAt: txTime,
      }, ctx)
      if (!auditRes.ok) {
        return { ok: false, error: auditRes.error }
      }
    }
    return res as { ok: true; alreadyRecorded?: boolean } | { ok: false; error: string }
  })
}

export function isBatchReturnPhase(batch: Pick<DispatchBatchRecord, "direction" | "stage">): boolean {
  return (
    batch.direction === "return" ||
    batch.stage === "Return loading" ||
    batch.stage === "Return in transit" ||
    batch.stage === "Returned"
  )
}

export function isBatchOutboundInTransit(batch: Pick<DispatchBatchRecord, "direction" | "stage">): boolean {
  return batch.stage === "Outbound in transit" || (batch.direction === "outbound" && batch.stage === "In Transit")
}

export function isBatchReturnInTransit(batch: Pick<DispatchBatchRecord, "direction" | "stage">): boolean {
  return batch.stage === "Return in transit" || (batch.direction === "return" && batch.stage === "In Transit")
}

export function getEventDispatchBatchBalances(
  state: OperationsStoreState,
  eventId: string,
) {
  const order = state.orderRequests.find((o) => o.eventId === eventId)
  const lines = getEventManifestLines(state, eventId)
  const batches = order?.dispatchBatches ?? []

  return lines.map((line) => {
    const outboundReservedQty = batches
      .filter((b) => !b.deletedAt && b.direction === "outbound" && b.stage !== "Cancelled")
      .reduce(
        (sum, b) =>
          sum +
          b.items
            .filter((i) => i.manifestLineId === line.lineId)
            .reduce((s, i) => s + i.plannedQty, 0),
        0,
      )
    const returnReservedQty = batches
      .filter((b) => !b.deletedAt && b.stage !== "Cancelled" && isBatchReturnPhase(b))
      .reduce(
        (sum, b) =>
          sum +
          b.items
            .filter((i) => i.manifestLineId === line.lineId)
            .reduce((s, i) => s + (b.direction === "outbound" ? (i.returnPlannedQty ?? i.actualQty ?? i.plannedQty) : i.plannedQty), 0),
        0,
      )
    const outboundRemainingQty = Math.max(0, line.plannedQty - outboundReservedQty)
    const recordedReturned = line.returnCounted ? line.returnedQty : 0
    const returnRemainingQty = Math.max(
      0,
      line.loadedQty - Math.max(recordedReturned, returnReservedQty),
    )

    return {
      line,
      outboundReservedQty,
      outboundRemainingQty,
      returnReservedQty,
      returnRemainingQty,
    }
  })
}

export async function createDispatchBatch(
  actor: OpsActor,
  payload: {
    eventId: string
    direction: DispatchBatchDirection
    vehicleType: string
    plateNumber: string
    driverName: string
    handoffNotes?: string
    assignedCrewEmails?: string[]
    items: { manifestLineId: string; qty: number }[]
  },
): Promise<{ ok: true; batch: DispatchBatchRecord } | { ok: false; error: string }> {
  const vehicleType = payload.vehicleType.trim()
  const plateNumber = payload.plateNumber.trim()
  const driverName = payload.driverName.trim()
  if (!vehicleType) return { ok: false, error: "Vehicle type is required." }
  if (!plateNumber) return { ok: false, error: "Plate number is required." }
  if (!driverName) return { ok: false, error: "Driver name is required." }
  if (!payload.items || payload.items.length === 0) {
    return { ok: false, error: "Select at least one asset with a positive quantity." }
  }

  return withOperationsAndAuthLocks(async (ctx) => {
    let createdBatch: DispatchBatchRecord | null = null
    const res = await mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }
    if (order.warehouseClosed) {
      return { ok: false, error: "Event accountability is closed; batches cannot be created." }
    }

    const balances = getEventDispatchBatchBalances(draft, payload.eventId)
    const seenIds = new Set<string>()
    const batchItems: DispatchBatchItem[] = []

    for (const reqItem of payload.items) {
      if (seenIds.has(reqItem.manifestLineId)) {
        return { ok: false, error: "Duplicate asset allocation within the same batch is not allowed." }
      }
      seenIds.add(reqItem.manifestLineId)
      const qty = Math.floor(Number(reqItem.qty))
      if (!Number.isFinite(qty) || qty <= 0) {
        return { ok: false, error: "Selected quantities must be greater than zero." }
      }
      const entry = balances.find((b) => b.line.lineId === reqItem.manifestLineId)
      if (!entry) {
        return { ok: false, error: `Manifest line ${reqItem.manifestLineId} not found for this event.` }
      }
      const maxAllowed =
        payload.direction === "outbound" ? entry.outboundRemainingQty : entry.returnRemainingQty
      if (qty > maxAllowed) {
        return {
          ok: false,
          error:
            payload.direction === "outbound"
              ? `Requested ${qty} for "${entry.line.name}" exceeds remaining dispatchable balance (${maxAllowed}).`
              : `Requested return ${qty} for "${entry.line.name}" exceeds remaining returnable balance (${maxAllowed}).`,
        }
      }

      batchItems.push({
        manifestLineId: entry.line.lineId,
        assetId: entry.line.sourceType === "stock" ? entry.line.sourceId : undefined,
        itemCode: entry.line.code,
        name: entry.line.name,
        kind: entry.line.sourceType === "custom" ? "Custom Fabrication" : "Stock",
        plannedQty: qty,
        actualQty: 0,
      })
    }

    const existingBatches = order.dispatchBatches ?? []
    const seq = existingBatches.length + 1
    const prefix = payload.direction === "outbound" ? "OUT" : "RET"
    const now = new Date().toISOString()
    const batch: DispatchBatchRecord = {
      id: `${prefix}-${order.id.slice(-4)}-${String(seq).padStart(2, "0")}`,
      eventId: order.eventId,
      direction: payload.direction,
      stage: "Planned",
      vehicleType,
      plateNumber,
      driverName,
      handoffNotes: payload.handoffNotes?.trim() || undefined,
      assignedCrewEmails: payload.assignedCrewEmails ?? [],
      items: batchItems,
      createdAt: now,
      createdByName: actor.name,
      createdByEmail: actor.email.toLowerCase(),
      updatedAt: now,
    }
      order.dispatchBatches = [...existingBatches, batch]
      createdBatch = batch
      return { ok: true }
    }, {
      policy: operationPolicy("dispatch:manage", "management", "create dispatch batch", actor),
      onPersistedAudit: () =>
        createdBatch
          ? {
              operationId: `dispatch-create:${createdBatch.id}`,
              actor,
              fallbackRole: "Warehouse Operations Manager",
              action: "Dispatch batch created",
              target: {
                type: "dispatch",
                id: createdBatch.id,
                label: `${createdBatch.id} · ${createdBatch.vehicleType} (${payload.eventId})`,
              },
              description: `Created ${createdBatch.direction} dispatch batch ${createdBatch.id} (${createdBatch.vehicleType}, ${createdBatch.plateNumber}).`,
              createdAt: createdBatch.createdAt,
            }
          : null,
    }, ctx)

    if (!res.ok || !createdBatch) return res as { ok: false; error: string }
    const created = createdBatch as DispatchBatchRecord
    if ((res as { savedToStorage?: boolean }).savedToStorage !== false) {
      const auditRes = await recordOperationsAuditWithRecovery(
        {
          operationId: `dispatch-create:${created.id}`,
          actor,
          fallbackRole: "Warehouse Operations Manager",
          action: "Dispatch batch created",
          target: { type: "dispatch", id: created.id, label: `${created.id} · ${created.vehicleType} (${payload.eventId})` },
          description: `Created ${created.direction} dispatch batch ${created.id} (${created.vehicleType}, ${created.plateNumber}).`,
          createdAt: created.createdAt,
        },
        ctx,
      )
      if (!auditRes.ok) {
        return { ok: false, error: auditRes.error }
      }
    }
    return { ok: true, batch: created }
  })
}

export async function updateDispatchBatchDetails(
  actor: OpsActor,
  payload: {
    eventId: string
    batchId: string
    vehicleType?: string
    plateNumber?: string
    driverName?: string
    handoffNotes?: string
    assignedCrewEmails?: string[]
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withOperationsAndAuthLocks(async (ctx) => {
    let eventLabel = payload.eventId
    let batchLabel = payload.batchId
    const initialOrder = readOperationsStore().orderRequests.find((o) => o.eventId === payload.eventId)
    const initialBatch = (initialOrder?.dispatchBatches ?? []).find((b) => b.id === payload.batchId)
    const expectedUpdatedAt = initialBatch?.updatedAt
    const operationId = `dispatch-update:${payload.batchId}:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    let auditCreatedAt = new Date().toISOString()

    const res = await mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false as const, error: "Event Order Request not found." }
    eventLabel = `${order.eventTitle} (${order.eventId})`
    if (order.warehouseClosed) {
      return { ok: false as const, error: "Event accountability is closed." }
    }
    const batch = (order.dispatchBatches ?? []).find((b) => b.id === payload.batchId)
    if (!batch) return { ok: false as const, error: "Dispatch batch not found." }
    batchLabel = `${batch.id} · ${batch.vehicleType} (${order.eventTitle})`
    void eventLabel
    if (batch.stage === "Cancelled") {
      return { ok: false, error: "Cancelled batches are preserved read-only for audit history." }
    }

    const inReturnPhase = isBatchReturnPhase(batch) && batch.direction === "outbound"
    if (payload.vehicleType !== undefined) {
      const v = payload.vehicleType.trim()
      if (!v) return { ok: false, error: "Vehicle type cannot be empty." }
      if (inReturnPhase) batch.returnVehicleType = v
      else batch.vehicleType = v
    }
    if (payload.plateNumber !== undefined) {
      const p = payload.plateNumber.trim()
      if (!p) return { ok: false, error: "Plate number cannot be empty." }
      if (inReturnPhase) batch.returnPlateNumber = p
      else batch.plateNumber = p
    }
    if (payload.driverName !== undefined) {
      const d = payload.driverName.trim() || "Unassigned"
      if (inReturnPhase) batch.returnDriverName = d
      else batch.driverName = d
    }
    if (payload.handoffNotes !== undefined) {
      const h = payload.handoffNotes.trim() || undefined
      if (inReturnPhase) batch.returnHandoffNotes = h
      else batch.handoffNotes = h
    }
    if (payload.assignedCrewEmails !== undefined) {
      batch.assignedCrewEmails = payload.assignedCrewEmails
    }
      auditCreatedAt = new Date().toISOString()
      batch.updatedAt = auditCreatedAt
      void actor
      return { ok: true as const }
    }, {
      operationId,
      targetKey: `dispatch-batch:${payload.eventId}:${payload.batchId}`,
      policy: operationPolicy("dispatch:manage", "management", "update dispatch batch details", actor),
      precondition: (draft) => {
        const ord = draft.orderRequests.find((o) => o.eventId === payload.eventId)
        const b = (ord?.dispatchBatches ?? []).find((x) => x.id === payload.batchId)
        if (!b || b.deletedAt) {
          return { ok: false, error: "This record has already been deleted.", superseded: true }
        }
        if (expectedUpdatedAt !== undefined && b.updatedAt !== expectedUpdatedAt) {
          return {
            ok: false,
            error: "This record has changed. Review it before trying again.",
            superseded: true,
          }
        }
        return { ok: true }
      },
      onPersistedAudit: () => ({
        operationId,
        actor,
        fallbackRole: "Warehouse Operations Manager",
        action: "Dispatch batch updated",
        target: { type: "dispatch", id: payload.batchId, label: batchLabel },
        description: `Updated dispatch batch details for ${batchLabel}.`,
        createdAt: auditCreatedAt,
      }),
    }, ctx)
    if (res.ok && (res as { savedToStorage?: boolean }).savedToStorage !== false) {
      const auditRes = await recordOperationsAuditWithRecovery(
        {
          operationId,
          actor,
          fallbackRole: "Warehouse Operations Manager",
          action: "Dispatch batch updated",
          target: { type: "dispatch", id: payload.batchId, label: batchLabel },
          description: `Updated dispatch batch details for ${batchLabel}.`,
          createdAt: auditCreatedAt,
        },
        ctx,
      )
      if (!auditRes.ok) {
        return { ok: false, error: auditRes.error }
      }
    }
    return res as { ok: true } | { ok: false; error: string }
  })
}

function applyTripReturnCount(
  order: WarehouseOrderRequest,
  batch: DispatchBatchRecord,
  manifestLineId: string,
  returnedQty: number,
): { ok: true; discrepancy: number } | { ok: false; error: string } {
  if (!Number.isSafeInteger(returnedQty) || returnedQty < 0) {
    return { ok: false, error: "Enter a whole number of returned units." }
  }
  const item = batch.items.find((i) => i.manifestLineId === manifestLineId)
  if (!item) return { ok: false, error: "Asset not found on this dispatch trip." }

  const plannedRet =
    batch.direction === "outbound"
      ? (item.returnPlannedQty ?? (item.actualQty > 0 ? item.actualQty : item.plannedQty))
      : item.plannedQty
  const nextQty = Math.floor(returnedQty)
  if (nextQty > plannedRet) {
    return {
      ok: false,
      error: `Returned quantity (${nextQty}) cannot exceed trip expected quantity (${plannedRet}) for "${item.name}".`,
    }
  }

  // Capture pre-edit event & per-trip state BEFORE mutating this item
  const assetId = item.assetId ?? item.manifestLineId.replace(/^(stk|fab)-/, "")
  const stockLine = order.stockLines.find((s) => s.assetId === assetId)
  const activeTripsForLine = (order.dispatchBatches ?? []).filter(
    (b) =>
      !b.deletedAt &&
      b.stage !== "Cancelled" &&
      b.items.some((i) => i.manifestLineId === manifestLineId),
  )
  const prevTripTotal = activeTripsForLine.reduce((sum, b) => {
    const bi = b.items.find((i) => i.manifestLineId === manifestLineId)
    if (!bi || !bi.returnCounted) return sum
    return sum + (bi.returnActualQty ?? 0)
  }, 0)
  const prevThisTripQty = item.returnCounted ? (item.returnActualQty ?? 0) : 0
  const nextTripTotal = prevTripTotal - prevThisTripQty + nextQty

  if (stockLine) {
    const outboundActual = stockLine.loadedQty > 0 ? stockLine.loadedQty : stockLine.releasedForLoadQty
    if (nextTripTotal > outboundActual) {
      return {
        ok: false,
        error: `Total returned quantity across trips (${nextTripTotal}) exceeds outbound quantity (${outboundActual}) for "${stockLine.name}".`,
      }
    }
  }

  const prevEventReturned = stockLine?.returnedQty ?? 0
  const prevEventCounted = Boolean(stockLine?.returnCounted)
  const prevEventUncertain = Boolean(stockLine?.legacyReturnUncertain)
  const prevLegacyBaseline = stockLine?.legacyEventReturnedQty

  const isAmbiguousLegacy =
    Boolean(stockLine) &&
    (prevLegacyBaseline !== undefined ||
      prevEventUncertain ||
      (prevEventCounted && prevEventReturned !== prevTripTotal))
  const legacyBaseline = isAmbiguousLegacy ? (prevLegacyBaseline ?? prevEventReturned) : undefined

  item.returnPlannedQty = plannedRet
  item.returnActualQty = nextQty
  item.returnCounted = true
  item.returnShortageQty = Math.max(0, plannedRet - nextQty)
  if (batch.direction === "return") {
    item.actualQty = nextQty
  }
  batch.updatedAt = new Date().toISOString()

  // Reconcile event-level stockLine return totals without overwriting ambiguous legacy totals
  if (stockLine) {
    const allTripsCounted =
      activeTripsForLine.length > 0 &&
      activeTripsForLine.every((b) => b.items.find((i) => i.manifestLineId === manifestLineId)?.returnCounted)

    if (legacyBaseline !== undefined) {
      stockLine.legacyEventReturnedQty = legacyBaseline
      // Only auto-clear legacy ambiguity if all trips are counted and match the preserved baseline exactly
      if (allTripsCounted && nextTripTotal === legacyBaseline) {
        const stateChanged =
          prevEventReturned !== nextTripTotal ||
          prevEventUncertain ||
          prevLegacyBaseline !== undefined
        if (stateChanged) {
          archiveReturnChecklist(order)
        }
        stockLine.returnedQty = nextTripTotal
        stockLine.returnCounted = true
        stockLine.legacyReturnUncertain = false
        stockLine.legacyEventReturnedQty = undefined
      } else {
        stockLine.returnedQty = legacyBaseline
        stockLine.legacyReturnUncertain = true
      }
    } else {
      const stateChanged =
        prevEventReturned !== nextTripTotal ||
        prevEventCounted !== allTripsCounted ||
        prevEventUncertain
      stockLine.returnedQty = nextTripTotal
      stockLine.returnCounted = allTripsCounted
      stockLine.legacyReturnUncertain = false

      if (stateChanged) {
        archiveReturnChecklist(order)
      }
    }
  }

  return { ok: true, discrepancy: Math.max(0, plannedRet - nextQty) }
}

export async function updateTripItemReturnedQuantity(
  actor: OpsActor,
  eventId: string,
  batchId: string,
  manifestLineId: string,
  returnedQty: number,
): Promise<{ ok: true; discrepancy: number } | { ok: false; error: string }> {
  if (!Number.isFinite(returnedQty) || returnedQty < 0) {
    return { ok: false, error: "Returned quantity must be a finite number (0 or greater)." }
  }
  return withOperationsAndAuthLocks(async (ctx) => {
    let eventLabel = eventId
    const initialOrder = readOperationsStore().orderRequests.find((o) => o.eventId === eventId)
    const initialBatch = (initialOrder?.dispatchBatches ?? []).find((b) => b.id === batchId && !b.deletedAt)
    const initialItem = initialBatch?.items.find((i) => i.manifestLineId === manifestLineId)
    const expectedReturnCounted = Boolean(initialItem?.returnCounted)
    const expectedReturnActualQty = initialItem?.returnActualQty
    const operationId = `trip-return:${batchId}:${manifestLineId}:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const txTime = new Date().toISOString()

    const res = await mutateOperationsStoreCoordinated<{ ok: true; discrepancy: number } | { ok: false; error: string }>((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }
    if (actor.role === "Ground Crew" && !matchesAccountRef(
      { accountId: order.teamLeadAccountId, email: order.teamLeadEmail }, actor,
    )) {
      return { ok: false as const, error: "Only the assigned event lead can save these counts." }
    }
    eventLabel = `${order.eventTitle} (${order.eventId})`
    if (order.warehouseClosed) {
      return {
        ok: false,
        error: "Cannot change return counts after Warehouse event accountability is closed.",
      }
    }
    const batch = (order.dispatchBatches ?? []).find((b) => b.id === batchId && !b.deletedAt)
    if (!batch) return { ok: false, error: "Dispatch trip not found." }
    if (batch.stage === "Cancelled") {
      return { ok: false, error: "Cancelled trips cannot record return counts." }
    }
    if (batch.stage === "Returned") {
      return { ok: false, error: "Returned trip counts are locked once marked Returned." }
    }

    return applyTripReturnCount(order, batch, manifestLineId, returnedQty)
    }, {
      operationId,
      targetKey: `trip-return:${eventId}:${batchId}:${manifestLineId}`,
      policy: operationPolicy("dispatch:manage", "checkpoint", "update trip item returned quantity", actor),
      precondition: (draft) => {
        const ord = draft.orderRequests.find((o) => o.eventId === eventId)
        const b = (ord?.dispatchBatches ?? []).find((x) => x.id === batchId && !x.deletedAt)
        const it = b?.items.find((i) => i.manifestLineId === manifestLineId)
        if (!b || !it) {
          return { ok: false, error: "This record has already been deleted.", superseded: true }
        }
        if (
          initialItem &&
          (Boolean(it.returnCounted) !== expectedReturnCounted ||
            it.returnActualQty !== expectedReturnActualQty)
        ) {
          return {
            ok: false,
            error: "This record has changed. Review it before trying again.",
            superseded: true,
          }
        }
        return { ok: true }
      },
      onPersistedAudit: () => ({
        operationId,
        actor,
        fallbackRole: "Ground Crew",
        action: "Return count submitted",
        target: { type: "dispatch", id: batchId, label: `${batchId} (${eventLabel})` },
        description: `Recorded return count (${returnedQty}) for item in ${batchId}.`,
        createdAt: txTime,
      }),
    }, ctx)
    if (res.ok && (res as { savedToStorage?: boolean }).savedToStorage !== false) {
      const auditRes = await recordOperationsAuditWithRecovery(
        {
          operationId,
          actor,
          fallbackRole: "Ground Crew",
          action: "Return count submitted",
          target: { type: "dispatch", id: batchId, label: `${batchId} (${eventLabel})` },
          description: `Recorded return count (${returnedQty}) for item in ${batchId}.`,
          createdAt: txTime,
        },
        ctx,
      )
      if (!auditRes.ok) {
        return { ok: false, error: auditRes.error }
      }
    }
    return res as { ok: true } | { ok: false; error: string } as { ok: true; discrepancy: number } | { ok: false; error: string }
  })
}

export async function reconcileLegacyReturnTotal(
  actor: OpsActor,
  eventId: string,
  assetId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let eventLabel = eventId
  const res = await mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === eventId)
    if (!order) return { ok: false as const, error: "Event Order Request not found." }
    eventLabel = `${order.eventTitle} (${order.eventId})`
    if (order.warehouseClosed) {
      return { ok: false, error: "Cannot reconcile return totals after Warehouse event accountability is closed." }
    }
    const stockLine = order.stockLines.find((s) => s.assetId === assetId)
    if (!stockLine) return { ok: false, error: "Manifest line not found." }

    const activeTripsForLine = (order.dispatchBatches ?? []).filter(
      (b) =>
        !b.deletedAt &&
        b.stage !== "Cancelled" &&
        b.items.some((i) => (i.assetId ?? i.manifestLineId) === assetId),
    )
    if (activeTripsForLine.length === 0) {
      return {
        ok: false,
        error: "No matching dispatch trips exist for this asset. Use manual Warehouse reconciliation with a verified quantity and reason.",
      }
    }
    const allTripsCounted = activeTripsForLine.every(
      (b) => b.items.find((i) => (i.assetId ?? i.manifestLineId) === assetId)?.returnCounted,
    )
    if (!allTripsCounted) {
      return {
        ok: false,
        error: "Record verified return counts for every trip carrying this asset before replacing the recorded total.",
      }
    }

    const totalTripCounted = activeTripsForLine.reduce((sum, b) => {
      const bi = b.items.find((i) => (i.assetId ?? i.manifestLineId) === assetId)
      return sum + (bi?.returnCounted ? (bi.returnActualQty ?? 0) : 0)
    }, 0)
    const outboundActual = stockLine.loadedQty > 0 ? stockLine.loadedQty : stockLine.releasedForLoadQty
    const nextReturned = Math.min(outboundActual, totalTripCounted)
    const previousReturned = stockLine.legacyEventReturnedQty ?? stockLine.returnedQty
    const stateChanged =
      stockLine.returnedQty !== nextReturned ||
      Boolean(stockLine.legacyReturnUncertain) ||
      stockLine.legacyEventReturnedQty !== undefined
    if (!stateChanged && stockLine.returnCounted) {
      return { ok: true }
    }

    if (stateChanged) {
      archiveReturnChecklist(order)
    }
    const now = new Date().toISOString()
    order.legacyReturnReconciliations = [
      ...(order.legacyReturnReconciliations ?? []),
      {
        eventId: order.eventId,
        assetId: stockLine.assetId,
        assetCode: stockLine.assetCode,
        assetName: stockLine.name,
        mode: "trip-totals",
        previousReturnedQty: previousReturned,
        reconciledReturnedQty: nextReturned,
        reason: "Reconciled from verified per-trip return counts.",
        supportingTripIds: activeTripsForLine.map((b) => b.id),
        reviewedByEmail: actor.email.toLowerCase(),
        reviewedByName: actor.name,
        reviewedAt: now,
      },
    ]
    stockLine.returnedQty = nextReturned
    stockLine.returnCounted = true
    stockLine.legacyReturnUncertain = false
    stockLine.legacyEventReturnedQty = undefined
    tryAutoCompleteWarehouseDispatch(draft, order, actor)
    return { ok: true as const }
  }, { policy: operationPolicy("dispatch:manage", "management", "reconcile legacy return total", actor) })
  void eventLabel
  return res as { ok: true } | { ok: false; error: string } as { ok: true; hasShortfall: boolean } | { ok: false; error: string }
}

export async function reconcileLegacyReturnManually(
  actor: OpsActor,
  eventId: string,
  assetId: string,
  payload: { verifiedQty: number; reason: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only the Warehouse Operations Manager can perform manual return count reconciliation.",
    }
  }
  if (!Number.isInteger(payload.verifiedQty) || payload.verifiedQty < 0) {
    return { ok: false, error: "Verified return quantity must be a whole number (0 or greater)." }
  }
  if (!payload.reason.trim()) {
    return { ok: false, error: "Enter a documented reason for manual return count reconciliation." }
  }
  let eventLabel = eventId
  const res = await mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === eventId)
    if (!order) return { ok: false as const, error: "Event Order Request not found." }
    eventLabel = `${order.eventTitle} (${order.eventId})`
    if (order.warehouseClosed) {
      return { ok: false, error: "Cannot reconcile return totals after Warehouse event accountability is closed." }
    }
    const stockLine = order.stockLines.find((s) => s.assetId === assetId)
    if (!stockLine) return { ok: false, error: "Manifest line not found." }

    const outboundActual = stockLine.loadedQty > 0 ? stockLine.loadedQty : stockLine.releasedForLoadQty
    if (payload.verifiedQty > outboundActual) {
      return {
        ok: false,
        error: `Verified return quantity (${payload.verifiedQty}) cannot exceed outbound quantity (${outboundActual}).`,
      }
    }

    const previousReturned = stockLine.legacyEventReturnedQty ?? stockLine.returnedQty
    const stateChanged =
      stockLine.returnedQty !== payload.verifiedQty ||
      Boolean(stockLine.legacyReturnUncertain) ||
      stockLine.legacyEventReturnedQty !== undefined
    if (!stateChanged && stockLine.returnCounted) {
      return { ok: true }
    }

    if (stateChanged) {
      archiveReturnChecklist(order)
    }

    const now = new Date().toISOString()
    order.legacyReturnReconciliations = [
      ...(order.legacyReturnReconciliations ?? []),
      {
        eventId: order.eventId,
        assetId: stockLine.assetId,
        assetCode: stockLine.assetCode,
        assetName: stockLine.name,
        mode: "manual-warehouse",
        previousReturnedQty: previousReturned,
        reconciledReturnedQty: payload.verifiedQty,
        reason: payload.reason.trim(),
        reviewedByEmail: actor.email.toLowerCase(),
        reviewedByName: actor.name,
        reviewedAt: now,
      },
    ]
    stockLine.returnedQty = payload.verifiedQty
    stockLine.returnCounted = true
    stockLine.legacyReturnUncertain = false
    stockLine.legacyEventReturnedQty = undefined
    tryAutoCompleteWarehouseDispatch(draft, order, actor)
    return { ok: true as const }
  }, { policy: operationPolicy("dispatch:manage", "warehouse", "reconcile legacy return manually", actor) })
  void eventLabel
  return res as { ok: true } | { ok: false; error: string } as { ok: true; hasShortfall: boolean } | { ok: false; error: string }
}

export async function advanceDispatchBatchStage(
  actor: OpsActor,
  payload: {
    eventId: string
    batchId: string
    nextStage: Exclude<DispatchBatchStage, "Cancelled" | "Planned">
    evidence?: CheckpointEvidence & { photoUrl?: string; notes?: string }
    counts?: Record<string, number>
    newDamage?: Record<string, { quantity: number; photoUrl: string; description: string }>
  },
): Promise<{ ok: true; alreadyRecorded?: boolean } | { ok: false; error: string }> {
  return withOperationsAndAuthLocks(async (ctx) => {
    let eventLabel = payload.eventId
    let batchLabel = payload.batchId
    let prevStage = ""
    let newlyAdvanced = false
    const operationId = `dispatch-stage:${payload.batchId}:${payload.nextStage}`
    const txTime = new Date().toISOString()
    const res = await mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false as const, error: "Event Order Request not found." }
    eventLabel = `${order.eventTitle} (${order.eventId})`
    if (order.warehouseClosed) {
      return { ok: false as const, error: "Event accountability is closed." }
    }
    const batch = (order.dispatchBatches ?? []).find((b) => b.id === payload.batchId)
    if (!batch || batch.deletedAt) return { ok: false as const, error: "Dispatch batch not found." }
    prevStage = batch.stage
    batchLabel = `${batch.id} · ${batch.vehicleType} (${order.eventTitle})`
    void eventLabel
    if (batch.stage === "Cancelled") {
      return { ok: false, error: "Cancelled batches cannot advance." }
    }

    let lines = getEventManifestLines(draft, order.eventId)
    const now = new Date().toISOString()

    if (payload.nextStage === "Loaded") {
      return applyBatchLoadingInDraft(draft, order, batch, actor, now, {
        counts: payload.counts,
        evidence: payload.evidence,
        notes: payload.evidence?.notes,
      })
    }

    if (payload.nextStage === "Outbound in transit" || (payload.nextStage === "In Transit" && batch.direction === "outbound")) {
      if (isOutboundBatchDeparted(batch)) {
        return { ok: true as const, alreadyRecorded: true }
      }
      if (batch.stage !== "Loaded") {
        return { ok: false, error: "Only a loaded batch can enter Outbound in transit." }
      }
      if (batch.direction === "outbound") {
        const transition = transitionOutboundBatchToTransit(draft, order, batch, lines, now, actor)
        if (!transition.ok) return transition
        return { ok: true as const, alreadyRecorded: transition.alreadyRecorded }
      } else {
        batch.stage = "Outbound in transit"
        batch.departedAt = batch.departedAt || now
        batch.departedByEmail = batch.departedByEmail ?? actor.email.toLowerCase()
        batch.departedByName = batch.departedByName ?? actor.name
        batch.updatedAt = now
      }
      return { ok: true as const, alreadyRecorded: false }
    }

    if (payload.nextStage === "Delivered") {
      if (batch.direction !== "outbound") {
        return { ok: false, error: "Only outbound trips transition to Delivered." }
      }
      if (batch.stage === "Delivered" || isBatchReturnPhase(batch)) {
        return { ok: true as const, alreadyRecorded: true }
      }
      const departureState = getEventOutboundDepartureState(order)
      if (!departureState.allDeparted) {
        return {
          ok: false,
          error: departureState.hasActiveOutboundBatches
            ? `All active outbound trucks must depart before confirming Venue Arrival (${departureState.progressLabel}).`
            : "Outbound departure must be confirmed before Venue Arrival.",
        }
      }
      if (!isBatchOutboundInTransit(batch)) {
        return { ok: false, error: "Only an outbound in-transit trip can be marked Delivered." }
      }
      const evidencePhoto = payload.evidence?.photoUrl?.trim() || ""
      if (!batch.venueArrival && !order.venueArrival && !evidencePhoto) {
        return {
          ok: false,
          error: "Venue Arrival confirmation photo is required before Delivered.",
        }
      }
      const auth = isAuthorizedCheckpointActor(actor, order)
      const venueRecord: ArrivalConfirmation = batch.venueArrival ?? order.venueArrival ?? {
        location: payload.evidence?.location,
        photoUrls: payload.evidence?.photoUrls ?? [evidencePhoto],
        checkpoint: "Venue Arrival",
        photoUrl: evidencePhoto,
        notes:
          payload.evidence?.notes?.trim() ||
          "Confirmed Venue Arrival on behalf of Ground Crew.",
        submittedByEmail: actor.email.toLowerCase(),
        submittedByName: actor.name,
        submittedAt: now,
        ...(auth.isWarehouseBackup && !auth.isLead
          ? { recordedOnBehalfOf: "Ground Crew" as const }
          : {}),
      }
      applyBatchVenueArrival(order, batch, venueRecord, actor, now)
      return { ok: true as const, alreadyRecorded: false }
    }

    if (payload.nextStage === "Return loading") {
      if (
        batch.stage === "Return loading" ||
        batch.stage === "Return in transit" ||
        batch.stage === "Returned"
      ) {
        return { ok: true as const, alreadyRecorded: true }
      }
      const canStartReturn =
        (batch.direction === "outbound" && batch.stage === "Delivered") ||
        (batch.direction === "return" && batch.stage === "Planned")
      if (!canStartReturn) {
        return { ok: false, error: "Return loading can only start after delivery (or from a planned return batch)." }
      }
      if (!batch.venueArrival && !order.venueArrival) {
        return {
          ok: false,
          error: "Venue Arrival must be confirmed before starting return loading.",
        }
      }
      batch.returnStartedAt = batch.returnStartedAt || now
      batch.returnStartedByEmail = batch.returnStartedByEmail ?? actor.email.toLowerCase()
      batch.returnStartedByName = batch.returnStartedByName ?? actor.name
      batch.returnVehicleType = batch.returnVehicleType ?? batch.vehicleType
      batch.returnPlateNumber = batch.returnPlateNumber ?? batch.plateNumber
      batch.returnDriverName = batch.returnDriverName ?? batch.driverName
      batch.returnHandoffNotes = batch.returnHandoffNotes ?? batch.handoffNotes
      for (const item of batch.items) {
        item.returnPlannedQty =
          item.returnPlannedQty ?? (batch.direction === "outbound" ? (item.actualQty || item.plannedQty) : item.plannedQty)
        item.returnActualQty = item.returnActualQty ?? 0
      }
      batch.stage = "Return loading"
      batch.updatedAt = now
      return { ok: true as const, alreadyRecorded: false }
    }

    if (payload.nextStage === "Return in transit" || (payload.nextStage === "In Transit" && batch.direction === "return")) {
      if (batch.stage === "Return in transit" || batch.stage === "Returned") {
        return { ok: true as const, alreadyRecorded: true }
      }
      const canEnterReturnTransit =
        batch.stage === "Return loading" || (batch.direction === "return" && batch.stage === "Loaded")
      if (!canEnterReturnTransit) {
        return { ok: false, error: "Only a return-loading batch can enter Return in transit." }
      }
      if (!batch.venueArrival && !order.venueArrival) {
        return {
          ok: false,
          error: "Venue Arrival must be confirmed before return transit.",
        }
      }
      batch.stage = "Return in transit"
      batch.returnDepartedAt = batch.returnDepartedAt || now
      batch.returnDepartedByEmail = batch.returnDepartedByEmail ?? actor.email.toLowerCase()
      batch.returnDepartedByName = batch.returnDepartedByName ?? actor.name
      if (batch.direction === "return") {
        batch.departedAt = batch.departedAt || now
      }
      batch.updatedAt = now
      return { ok: true as const, alreadyRecorded: false }
    }

    if (payload.nextStage === "Returned") {
      if (batch.stage === "Returned") {
        return { ok: true as const, alreadyRecorded: true }
      }
      const auth = isAuthorizedCheckpointActor(actor, order)
      if (!auth.authorized) {
        return {
          ok: false,
          error: `Only the currently designated Team Lead (${order.teamLeadName || "Unassigned"}) or authorized Warehouse staff can mark a truck as Returned.`,
        }
      }
      // Commit arrival evidence, counts and the final inventory release together.
      if (payload.counts) {
        if (!auth.isLead) return { ok: false, error: "Only the assigned team lead can confirm quantities." }
        if (!isBatchReturnInTransit(batch) && batch.stage !== "Return loading" &&
            !(batch.direction === "return" && batch.stage === "Loaded")) {
          return { ok: false, error: "Start the return trip first." }
        }
        if (!batch.warehouseArrival?.photoUrl) {
          const photoUrl = payload.evidence?.photoUrl?.trim()
          if (!photoUrl) return { ok: false, error: "Add the warehouse arrival photo." }
          batch.warehouseArrival = {
            checkpoint: "Warehouse Arrival", photoUrl, notes: "Warehouse arrival confirmed.",
            submittedAt: now, submittedByEmail: actor.email, submittedByName: actor.name,
            submittedByAccountId: order.teamLeadAccountId,
          }
        }
        if (!isBatchReturnInTransit(batch)) {
          if (!batch.venueArrival && !order.venueArrival) return { ok: false, error: "Confirm venue arrival first." }
          batch.stage = "Return in transit"
          batch.returnDepartedAt ??= now
          batch.returnDepartedByEmail = actor.email
          batch.returnDepartedByName = actor.name
        }
        if (Object.keys(payload.counts).length !== batch.items.length) {
          return { ok: false, error: "Truck contents changed. Review the quantities again." }
        }
        for (const item of batch.items) {
          const saved = applyTripReturnCount(order, batch, item.manifestLineId, payload.counts[item.manifestLineId])
          if (!saved.ok) return saved
          const damage = payload.newDamage?.[item.manifestLineId]
          if (damage) {
            if (damage.quantity > (item.returnActualQty ?? 0)) {
              return { ok: false, error: "Damage cannot exceed the units received." }
            }
            const report = recordIncidentInDraft(draft, actor, {
              ...damage, eventId: order.eventId, batchId: batch.id, checkpoint: "Warehouse Arrival",
              itemCode: item.itemCode, itemName: item.name, reportType: "Damage",
            })
            if (!report.ok) return report
          }
        }
        lines = getEventManifestLines(draft, order.eventId)
      }
      if (!isBatchReturnInTransit(batch)) {
        return { ok: false, error: "Only a return in-transit trip can be marked Returned." }
      }
      const arrivalPhoto = batch.warehouseArrival?.photoUrl || order.warehouseArrival?.photoUrl
      if (!arrivalPhoto) {
        return {
          ok: false,
          error: "Team Lead Warehouse Arrival confirmation photo is required before Returned.",
        }
      }
      for (const item of batch.items) {
        const line = lines.find((l) => l.lineId === item.manifestLineId)
        if (!line) return { ok: false, error: `Manifest line for ${item.name} not found.` }
        if (line.legacyReturnUncertain) {
          return {
            ok: false,
            error: `Item "${item.name}" has conflicting records. Ask Warehouse to review Damage & Missing.`,
          }
        }
        if (!item.returnCounted) {
          return {
            ok: false,
            error: `Record verified return count for "${item.name}" on trip ${batch.id} before marking trip Returned.`,
          }
        }
        const plannedRet =
          batch.direction === "outbound"
            ? (item.returnPlannedQty ?? (item.actualQty > 0 ? item.actualQty : item.plannedQty))
            : item.plannedQty
        const actualRet = Math.max(0, Math.min(plannedRet, item.returnActualQty ?? 0))

        // Prevent duplicate counting across other already-returned trips
        const alreadyClaimedReturned = (order.dispatchBatches ?? [])
          .filter(
            (other) =>
              other.id !== batch.id &&
              !other.deletedAt &&
              other.stage === "Returned",
          )
          .reduce(
            (sum, other) =>
              sum +
              other.items
                .filter((otherItem) => otherItem.manifestLineId === item.manifestLineId)
                .reduce(
                  (s, otherItem) =>
                    s + (other.direction === "outbound" ? (otherItem.returnActualQty ?? 0) : otherItem.actualQty),
                  0,
                ),
            0,
          )
        if (actualRet > 0 && line.returnCounted && alreadyClaimedReturned + actualRet > line.returnedQty) {
          return {
            ok: false,
            error: `Return count for "${item.name}" (${actualRet}) exceeds remaining event counted returns (${Math.max(0, line.returnedQty - alreadyClaimedReturned)}).`,
          }
        }

        // Attribute only explicitly trip-linked or trip-allocated damage without silent capping
        const cap = getTripItemDamageSummary(draft.incidentReports, order, batch, item)
        if (cap.isExcessive) {
          return {
            ok: false,
            error: `Trip ${batch.id} has excessive damage allocations (${cap.existingDamageAllocated} allocated vs ${cap.tripAccountableQty} carried) for "${item.name}". Review allocations before completing return.`,
          }
        }

        item.returnPlannedQty = plannedRet
        item.returnActualQty = actualRet
        item.returnShortageQty = Math.max(0, plannedRet - actualRet)
        item.returnDamagedQty = cap.existingDamageAllocated
        if (batch.direction === "return") {
          item.actualQty = actualRet
        }
      }
      batch.stage = "Returned"
      batch.returnedAt = batch.returnedAt || now
      batch.returnDepartedAt = batch.returnDepartedAt || now
      batch.departedAt = batch.departedAt || now
      batch.updatedAt = now
      const allReturned = order.dispatchBatches?.every(
        trip => trip.deletedAt || trip.stage === "Cancelled" || trip.stage === "Returned",
      )
      if (allReturned) {
        order.warehouseArrival ??= batch.warehouseArrival
        const finalized = finalizeVerifiedReturns(draft, order, actor, "Verified at warehouse arrival.")
        if (!finalized.ok) return finalized
      }
      newlyAdvanced = true
      return { ok: true }
    }

      void actor
      return { ok: false as const, error: "Unsupported stage transition." }
    }, {
      operationId,
      rollbackOnStorageFailure: payload.nextStage === "Returned",
      policy: operationPolicy("dispatch:manage", "checkpoint", "advance dispatch batch stage", actor),
      onPersistedAudit: () =>
        newlyAdvanced
          ? {
              operationId,
              actor,
              fallbackRole: actor.role === "Ground Crew" ? "Ground Crew" : "Warehouse Operations Manager",
              action: "Dispatch batch stage updated",
              target: { type: "dispatch", id: payload.batchId, label: batchLabel },
              description: `Moved dispatch batch ${batchLabel} from ${prevStage} to ${payload.nextStage}.`,
              changes: [{ field: "stage", from: prevStage, to: payload.nextStage }],
              createdAt: txTime,
            }
          : null,
    }, ctx)
    if (res.ok && (res as { savedToStorage?: boolean }).savedToStorage !== false && !res.alreadyRecorded) {
      const auditRes = await recordOperationsAuditWithRecovery({
        operationId,
        actor,
        fallbackRole: actor.role === "Ground Crew" ? "Ground Crew" : "Warehouse Operations Manager",
        action: "Dispatch batch stage updated",
        target: { type: "dispatch", id: payload.batchId, label: batchLabel },
        description: `Moved dispatch batch ${batchLabel} from ${prevStage} to ${payload.nextStage}.`,
        changes: [{ field: "stage", from: prevStage, to: payload.nextStage }],
        createdAt: txTime,
      }, ctx)
      if (!auditRes.ok) {
        return { ok: false, error: auditRes.error }
      }
    }
    return res as { ok: true; alreadyRecorded?: boolean } | { ok: false; error: string }
  })
}

export async function cancelDispatchBatch(
  actor: OpsActor,
  payload: { eventId: string; batchId: string; reason?: string; deleteFromDispatch?: boolean },
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withOperationsAndAuthLocks(async (ctx) => {
    let prevStage = ""
    let batchLabel = payload.batchId
    let newlyCancelled = false
    const operationId = `dispatch-${payload.deleteFromDispatch ? "delete" : "cancel"}:${payload.batchId}`
    const txTime = new Date().toISOString()
    const res = await mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false as const, error: "Event Order Request not found." }
    const batch = (order.dispatchBatches ?? []).find((b) => b.id === payload.batchId)
    if (!batch) return { ok: false as const, error: "Dispatch batch not found." }
    prevStage = batch.stage
    batchLabel = `${batch.id} · ${batch.vehicleType} (${order.eventTitle})`

    if (
      batch.departedAt ||
      batch.stage === "Outbound in transit" ||
      batch.stage === "In Transit" ||
      batch.stage === "Delivered" ||
      batch.stage === "Return loading" ||
      batch.stage === "Return in transit" ||
      batch.stage === "Returned"
    ) {
      return {
        ok: false,
        error: "Departed or completed batches cannot be cancelled or deleted.",
      }
    }
    if (payload.deleteFromDispatch && order.warehouseClosed) {
      return { ok: false, error: "Event accountability is closed." }
    }
    if (batch.stage === "Cancelled") {
      if (payload.deleteFromDispatch && !batch.deletedAt) {
        const now = new Date().toISOString()
        batch.deletedAt = now
        batch.updatedAt = now
      }
      return { ok: true }
    }

    if (batch.direction === "outbound" && batch.stockTransferredAt) {
      for (const item of batch.items) {
        const stockLine = order.stockLines.find(
          (l) => l.assetId === (item.assetId ?? item.manifestLineId),
        )
        if (!stockLine) continue
        const lineDispatched = stockLine.dispatchedQty ?? 0
        const reverseQty = Math.min(item.actualQty, lineDispatched)
        if (reverseQty > 0) {
          const inv = draft.inventory.find((i) => i.assetId === stockLine.assetId)
          if (inv) {
            const actualReverse = Math.min(reverseQty, inv.dispatchedStock)
            inv.dispatchedStock = Math.max(0, inv.dispatchedStock - actualReverse)
            inv.allocatedStock += actualReverse
            inv.availableStock = Math.max(
              0,
              inv.totalStock - inv.allocatedStock - inv.dispatchedStock - inv.damagedCount - inv.missingCount,
            )
            stockLine.dispatchedQty = Math.max(0, lineDispatched - actualReverse)
          } else {
            stockLine.dispatchedQty = Math.max(0, lineDispatched - reverseQty)
          }
        }
      }
      batch.stockTransferredAt = undefined
    }

    batch.stage = "Cancelled"
    batch.cancelledAt = new Date().toISOString()
    batch.cancelReason = payload.reason?.trim() || `Cancelled by ${actor.name}`
    if (payload.deleteFromDispatch) batch.deletedAt = batch.cancelledAt
    batch.updatedAt = batch.cancelledAt
      tryAutoCompleteWarehouseDispatch(draft, order, actor)
      newlyCancelled = true
      return { ok: true as const }
    }, {
      operationId,
      policy: operationPolicy("dispatch:manage", "management", "cancel dispatch batch", actor),
      onPersistedAudit: () =>
        newlyCancelled
          ? {
              operationId,
              actor,
              fallbackRole: "Warehouse Operations Manager",
              action: payload.deleteFromDispatch ? "Dispatch batch deleted" : "Dispatch batch stage updated",
              target: { type: "dispatch", id: payload.batchId, label: batchLabel },
              description: payload.deleteFromDispatch
                ? `Deleted dispatch batch ${batchLabel} (previous stage: ${prevStage}).`
                : `Cancelled dispatch batch ${batchLabel} (previous stage: ${prevStage}).`,
              changes: [{ field: "stage", from: prevStage, to: payload.deleteFromDispatch ? "Deleted" : "Cancelled" }],
              createdAt: txTime,
            }
          : null,
    }, ctx)
    if (res.ok && (res as { savedToStorage?: boolean }).savedToStorage !== false) {
      const auditRes = await recordOperationsAuditWithRecovery({
        operationId,
        actor,
        fallbackRole: "Warehouse Operations Manager",
        action: payload.deleteFromDispatch ? "Dispatch batch deleted" : "Dispatch batch stage updated",
        target: { type: "dispatch", id: payload.batchId, label: batchLabel },
        description: payload.deleteFromDispatch
          ? `Deleted dispatch batch ${batchLabel} (previous stage: ${prevStage}).`
          : `Cancelled dispatch batch ${batchLabel} (previous stage: ${prevStage}).`,
        changes: [{ field: "stage", from: prevStage, to: payload.deleteFromDispatch ? "Deleted" : "Cancelled" }],
        createdAt: txTime,
      }, ctx)
      if (!auditRes.ok) {
        return { ok: false, error: auditRes.error }
      }
    }
    return res as { ok: true } | { ok: false; error: string }
  })
}

export type PostEventPullOutReadiness = {
  venueArrivalRecorded: boolean
  eventEndMs: number | null
  eventEndPassed: boolean
  canConfirmPullOut: boolean
  blockReason: string | null
}

/**
 * Shared readiness check for Stage 3 (Post-Event Pull-Out).
 * Requires BOTH recorded Venue Arrival AND current time past the scheduled event end time.
 */
export function getPostEventPullOutReadiness(
  order: Pick<WarehouseOrderRequest, "venueArrival" | "endDateTime" | "warehouseClosed" | "dispatchBatches">,
  nowMs = Date.now(),
  batchId?: string,
): PostEventPullOutReadiness {
  const targetBatch = batchId
    ? (order.dispatchBatches ?? []).find((b) => b.id === batchId && !b.deletedAt && b.stage !== "Cancelled")
    : undefined
  const venueArrivalRecorded = Boolean(
    targetBatch
      ? targetBatch.venueArrival || targetBatch.stage === "Delivered" || isBatchReturnPhase(targetBatch) || order.venueArrival
      : order.venueArrival ||
      (order.dispatchBatches ?? []).some(
        (b) => !b.deletedAt && b.stage !== "Cancelled" && (Boolean(b.venueArrival) || b.stage === "Delivered" || isBatchReturnPhase(b)),
      ),
  )
  const rawEnd = order.endDateTime?.trim() || ""
  const eventEndMs = /^\d{4}-\d{2}-\d{2}$/.test(rawEnd)
    ? parseManilaDateTimeMs(`${rawEnd}T23:59:59`)
    : parseManilaDateTimeMs(rawEnd)
  const eventEndPassed = eventEndMs !== null && nowMs >= eventEndMs
  const pullOutTimeAllowed = eventEndMs !== null && (qualityInspectionEnabled || eventEndPassed)

  let blockReason: string | null = null
  if (order.warehouseClosed) {
    blockReason = "Cannot confirm Post-Event Pull-Out after Warehouse event accountability is closed."
  } else if (!venueArrivalRecorded && !pullOutTimeAllowed) {
    blockReason =
      eventEndMs === null
        ? "Confirm Venue Arrival and ensure a valid scheduled event end time has passed before confirming Post-Event Pull-Out."
        : "Confirm Venue Arrival and wait until the scheduled event end time has passed before confirming Post-Event Pull-Out."
  } else if (!venueArrivalRecorded) {
    blockReason = "Confirm Venue Arrival before confirming Post-Event Pull-Out."
  } else if (eventEndMs === null) {
    blockReason = "Scheduled event end time must be set and passed before confirming Post-Event Pull-Out."
  } else if (!pullOutTimeAllowed) {
    blockReason = "Post-Event Pull-Out can only be confirmed after the scheduled event end time has passed."
  }

  return {
    venueArrivalRecorded,
    eventEndMs,
    eventEndPassed,
    canConfirmPullOut: !order.warehouseClosed && venueArrivalRecorded && pullOutTimeAllowed,
    blockReason,
  }
}

/**
 * Stage 3 (POST-EVENT PULL-OUT) — before warehouse arrival:
 * Confirms post-event departure from the venue for the assigned event.
 * Scoped strictly to the designated Onsite Event Lead for that event, and allowed only after
 * venue arrival is recorded and the scheduled event end time has passed.
 */
export async function confirmPostEventPullOut(
  actor: OpsActor,
  eventId: string,
  payload: CheckpointEvidence & { notes: string; photoUrl?: string; batchId?: string; flags?: VenueNote[] },
): Promise<{ ok: true; alreadyConfirmed?: boolean; alreadyRecorded?: boolean } | { ok: false; error: string }> {
  return withOperationsAndAuthLocks(async (ctx) => {
    let eventLabel = eventId
    let onBehalfOfGroundCrew = false
    const afterSave: Array<() => void> = []
    let newlyConfirmed = false
    const operationId = payload.batchId ? `post-event-pullout:${eventId}:${payload.batchId}` : `post-event-pullout:${eventId}`
    const txTime = new Date().toISOString()
    const res = await mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === eventId)
    if (!order) return { ok: false as const, error: "Event Order Request not found." }
    eventLabel = `${order.eventTitle} (${order.eventId})`

    if (order.warehouseClosed) {
      return {
        ok: false,
        error: "Cannot confirm Post-Event Pull-Out after Warehouse event accountability is closed.",
      }
    }

    const auth = isAuthorizedCheckpointActor(actor, order)
    if (!auth.authorized) {
      return {
        ok: false,
        error: `Only the designated Onsite Event Lead (${order.teamLeadName || "Unassigned"}) or authorized Warehouse staff can confirm Post-Event Pull-Out for this event.`,
      }
    }
    onBehalfOfGroundCrew = auth.isWarehouseBackup && !auth.isLead

    const now = new Date().toISOString()
    if (payload.batchId) {
      const batch = (order.dispatchBatches ?? []).find(
        (b) => b.id === payload.batchId && !b.deletedAt && b.stage !== "Cancelled",
      )
      if (!batch) {
        return { ok: false, error: "Selected dispatch batch not found." }
      }
      if (batch.postEventPullOut || batch.returnStartedAt || isBatchReturnPhase(batch)) {
        return { ok: true as const, alreadyConfirmed: true, alreadyRecorded: true }
      }
      const readiness = getPostEventPullOutReadiness(order, Date.now(), batch.id)
      if (!readiness.canConfirmPullOut) {
        return {
          ok: false,
          error: readiness.blockReason || "Post-Event Pull-Out requirements are not met yet.",
        }
      }
      const cleanPhotoUrls = (payload.photoUrls ?? [])
        .map((u) => u.trim())
        .filter((u) => u.length > 0)
      const primaryPhotoUrl = payload.photoUrl?.trim() || cleanPhotoUrls[0] || ""
      if (!primaryPhotoUrl && cleanPhotoUrls.length === 0) {
        return {
          ok: false,
          error: "At least one Post-Event Pull-Out photo is required before starting the return.",
        }
      }
      const resolvedPhotoUrls =
        cleanPhotoUrls.length > 0 ? cleanPhotoUrls : [primaryPhotoUrl]
      // Record only explicit pull-out flags in the same transaction as this truck.
      afterSave.length = 0
      const reported = new Set<string>()
      for (const flag of payload.flags ?? []) {
        const item = batch.items.find(i => i.manifestLineId === flag.lineId)
        if (!item || flag.batchId !== batch.id || reported.has(flag.lineId) ||
            flag.quantity > (item.returnPlannedQty ?? (item.actualQty || item.plannedQty))) {
          return { ok: false, error: "The return load changed. Check this truck's assets again." }
        }
        reported.add(flag.lineId)
        const result = recordIncidentInDraft(draft, actor, {
          eventId, batchId: batch.id, checkpoint: "Event Hours",
          itemCode: item.itemCode, itemName: item.name,
          reportType: flag.type === "Damaged" ? "Damage" : "Missing",
          quantity: flag.quantity, description: flag.note,
          photoUrl: flag.photoUrls[0] ?? "", photoUrls: flag.photoUrls,
        }, afterSave)
        if (!result.ok) return result
      }
      const pullOutRecord = {
        location: payload.location,
        photoUrls: resolvedPhotoUrls,
        confirmedByEmail: actor.email.trim().toLowerCase(),
        confirmedByName: actor.name,
        confirmedAt: now,
        notes: payload.notes.trim() || "Confirmed Post-Event Pull-Out departure from the venue.",
        photoUrl: primaryPhotoUrl,
        ...(onBehalfOfGroundCrew ? { recordedOnBehalfOf: "Ground Crew" as const } : {}),
      }
      newlyConfirmed = true
      batch.postEventPullOut = pullOutRecord
      batch.returnStartedAt = batch.returnStartedAt || now
      batch.returnStartedByEmail = actor.email.trim().toLowerCase()
      batch.returnStartedByName = actor.name
      batch.returnVehicleType = batch.returnVehicleType ?? batch.vehicleType
      batch.returnPlateNumber = batch.returnPlateNumber ?? batch.plateNumber
      batch.returnDriverName = batch.returnDriverName ?? batch.driverName
      batch.returnHandoffNotes = batch.returnHandoffNotes ?? batch.handoffNotes
      for (const item of batch.items) {
        item.returnPlannedQty =
          item.returnPlannedQty ?? (batch.direction === "outbound" ? (item.actualQty || item.plannedQty) : item.plannedQty)
        item.returnActualQty = item.returnActualQty ?? 0
      }
      batch.stage = "Return loading"
      batch.updatedAt = now

      const activeOutbound = (order.dispatchBatches ?? []).filter(
        (b) => b.direction === "outbound" && !b.deletedAt && b.stage !== "Cancelled",
      )
      if (
        activeOutbound.length > 0 &&
        activeOutbound.every((b) => Boolean(b.returnStartedAt) || isBatchReturnPhase(b)) &&
        !order.postEventPullOut
      ) {
        order.postEventPullOut = pullOutRecord
      }
      return { ok: true as const, alreadyConfirmed: false, alreadyRecorded: false }
    }

    if (order.postEventPullOut) {
      return { ok: true, alreadyConfirmed: true, alreadyRecorded: true }
    }

    const readiness = getPostEventPullOutReadiness(order)
    if (!readiness.canConfirmPullOut) {
      return {
        ok: false,
        error: readiness.blockReason || "Post-Event Pull-Out requirements are not met yet.",
      }
    }

    order.postEventPullOut = {
      location: payload.location,
      photoUrls: payload.photoUrls,
      confirmedByEmail: actor.email.trim().toLowerCase(),
      confirmedByName: actor.name,
      confirmedAt: now,
      notes: payload.notes.trim() || "Confirmed Post-Event Pull-Out departure from the venue.",
      photoUrl: payload.photoUrl?.trim() || undefined,
      ...(onBehalfOfGroundCrew ? { recordedOnBehalfOf: "Ground Crew" as const } : {}),
    }

      newlyConfirmed = true
      return { ok: true as const, alreadyConfirmed: false, alreadyRecorded: false }
    }, {
      operationId,
      rollbackOnStorageFailure: true,
      policy: operationPolicy("dispatch:manage", "checkpoint", "confirm post event pull out", actor),
      onPersistedAudit: () =>
        newlyConfirmed
          ? {
              operationId,
              actor,
              fallbackRole: onBehalfOfGroundCrew ? "Warehouse Operations Manager" : "Ground Crew",
              action: "Dispatch batch stage updated",
              target: { type: "order", id: eventId, label: eventLabel },
              description: payload.batchId
                ? `Confirmed Post-Event Pull-Out for batch ${payload.batchId} (${eventLabel})${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`
                : `Confirmed Post-Event Pull-Out for ${eventLabel}${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`,
              createdAt: txTime,
            }
          : null,
    }, ctx)
    if (res.ok && (res as { savedToStorage?: boolean }).savedToStorage !== false && !res.alreadyConfirmed) {
      for (const sendReport of afterSave) sendReport()
      const auditRes = await recordOperationsAuditWithRecovery({
        operationId,
        actor,
        fallbackRole: onBehalfOfGroundCrew ? "Warehouse Operations Manager" : "Ground Crew",
        action: "Dispatch batch stage updated",
        target: { type: "order", id: eventId, label: eventLabel },
        description: payload.batchId
          ? `Confirmed Post-Event Pull-Out for batch ${payload.batchId} (${eventLabel})${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`
          : `Confirmed Post-Event Pull-Out for ${eventLabel}${onBehalfOfGroundCrew ? " on behalf of Ground Crew" : ""}.`,
        createdAt: txTime,
      }, ctx)
      if (!auditRes.ok) {
        return { ok: false, error: auditRes.error }
      }
    }
    return res as { ok: true; alreadyConfirmed?: boolean; alreadyRecorded?: boolean } | { ok: false; error: string }
  })
}
