import { qualityInspectionEnabled } from "./quality-inspection"
import { MANILA_TIME_ZONE } from "../auth/manilaTime"
import {
  DEFAULT_PRODUCTIVE_HOURS_PER_DAY,
  calculateJobEstimatedLaborHours,
} from "./staffing-calculator"
import {
  getAvailableGroundCrewAccounts,
  readOperationsStore,
} from "./store-core"
import type { EstimateBasis, OperationsStoreState } from "./types"

/** Warehouse production deadline is 2 Manila calendar days before the event date. */
export const PRE_EVENT_PRODUCTION_DEADLINE_DAYS = 2

/** Minimum preparation/production window (1 day) before the pre-event deadline. */
export const MIN_PREPARATION_DAYS = 1

/** Fixed 3-calendar-day scheduling buffer from today (Asia/Manila). */
export const EVENT_SCHEDULING_BUFFER_DAYS =
  PRE_EVENT_PRODUCTION_DEADLINE_DAYS + MIN_PREPARATION_DAYS

/** Default per-unit fabrication labor estimate used by Warehouse before job sizing. */
export const DEFAULT_CUSTOM_ITEM_HOURS_PER_UNIT = DEFAULT_PRODUCTIVE_HOURS_PER_DAY

export function getManilaNowParts(now = new Date()): {
  dateKey: string
  totalMinutes: number
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: MANILA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now)
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? ""
  return {
    dateKey: `${get("year")}-${get("month")}-${get("day")}`,
    totalMinutes: Number(get("hour")) * 60 + Number(get("minute")),
  }
}

export function shiftManilaDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split("-").map(Number)
  const next = new Date(Date.UTC(y, m - 1, d + deltaDays))
  return next.toISOString().slice(0, 10)
}

export function computeProductionDeadlineDateKey(eventDateKey: string): string {
  const deadline = shiftManilaDateKey(eventDateKey, -PRE_EVENT_PRODUCTION_DEADLINE_DAYS)
  if (!qualityInspectionEnabled) return deadline
  const today = getManilaNowParts().dateKey
  return deadline < today && eventDateKey >= today ? today : deadline
}

/**
 * Checks whether Event Manager may use the start time in Asia/Manila.
 */
export function isEventStartBlockedInManila(
  startDateTime: string,
  now = new Date(),
): boolean {
  const trimmed = (startDateTime ?? "").trim()
  if (!trimmed) return false
  const startDate = trimmed.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return false
  const nowParts = getManilaNowParts(now)
  if (startDate < nowParts.dateKey) return true
  if (startDate > nowParts.dateKey || qualityInspectionEnabled) return false
  const timeMatch = trimmed.match(/T(\d{2}):(\d{2})/)
  if (!timeMatch) return true
  const startMinutes = Number(timeMatch[1]) * 60 + Number(timeMatch[2])
  return startMinutes <= nowParts.totalMinutes
}

export function parseVendorLeadTimeDays(leadTime?: string): number | null {
  if (!leadTime) return null
  const normalized = leadTime.trim().toLowerCase()
  if (!normalized) return null
  const hoursMatch = normalized.match(
    /(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/,
  )
  if (hoursMatch) {
    const hrs = Number(hoursMatch[1])
    if (Number.isFinite(hrs) && hrs > 0) {
      return Math.max(1, Math.ceil(hrs / 24))
    }
  }
  const dayMatch = normalized.match(
    /(\d+)\s*(?:-\s*(\d+))?\s*(?:business\s+)?(?:d|day|days)\b/,
  )
  if (dayMatch) {
    const upper = dayMatch[2] ? Number(dayMatch[2]) : Number(dayMatch[1])
    if (Number.isFinite(upper) && upper > 0) return upper
  }
  const weekMatch = normalized.match(/(\d+)\s*(?:w|wk|wks|week|weeks)\b/)
  if (weekMatch) {
    const wks = Number(weekMatch[1])
    if (Number.isFinite(wks) && wks > 0) return wks * 7
  }
  return null
}

export interface EventSchedulingInput {
  eventId?: string
  approvedAt?: string
  requirements?: ReadonlyArray<{ assetId: string; quantity: number }>
  customItems?: ReadonlyArray<{
    id?: string
    name: string
    quantity: number
    estimatedHoursPerUnitOrSet?: number
    estimateBasis?: EstimateBasis
  }>
  replenishments?: ReadonlyArray<{ assetId: string; shortage?: number }>
  rentals?: ReadonlyArray<{ vendorId?: string; selected?: boolean }>
}

export interface EventSchedulingBuffer {
  todayKey: string
  minStartDateKey: string
  bufferDays: number
  preEventDeadlineDays: number
  preparationDays: number
  vendorLeadDays: number
  combinedFabricationHours: number
  sharedCrewCapacity: number
}

export interface WarehouseOperationalWarning {
  kind: "late-approval" | "deadline" | "capacity" | "procurement"
  message: string
}

export interface EventOperationalReadiness {
  todayKey: string
  eventDateKey: string
  deadlineDateKey: string
  availablePrepDays: number
  preparationDays: number
  vendorLeadDays: number
  combinedFabricationHours: number
  sharedCrewCapacity: number
  warnings: WarehouseOperationalWarning[]
}

/**
 * Single source of truth for event scheduling and Warehouse workload metrics.
 * Applies the Event Manager booking buffer (Asia/Manila) while
 * calculating Warehouse fabrication, shared-crew capacity, and vendor lead times.
 */
export function computeEventSchedulingBuffer(
  input?: EventSchedulingInput,
  opsState: OperationsStoreState = readOperationsStore(),
): EventSchedulingBuffer {
  const todayKey = getManilaNowParts().dateKey
  let preparationDays = MIN_PREPARATION_DAYS
  let vendorLeadDays = 0

  const vendors = (opsState.vendors ?? []).filter(
    (v) => v.status === "Active" && !v.archivedAt,
  )
  const vendorById = new Map(vendors.map((v) => [v.id, v]))
  const inventoryById = new Map(
    (opsState.inventory ?? []).map((item) => [item.assetId, item]),
  )

  let combinedFabricationHours = 0
  let maxJobMinCrew = 1
  const coveredCustomItemIds = new Set<string>()
  const assignedCrewEmails = new Set<string>()

  if (input?.eventId) {
    const eventJobs = (opsState.fabricationJobs ?? []).filter(
      (j) => j.eventId === input.eventId && j.status !== "Ready to Load",
    )
    for (const job of eventJobs) {
      if (job.customItemId) coveredCustomItemIds.add(job.customItemId)
      for (const email of job.assignedCrewEmails ?? []) {
        if (email) assignedCrewEmails.add(email.toLowerCase())
      }
      for (const email of job.participantEmails ?? []) {
        if (email) assignedCrewEmails.add(email.toLowerCase())
      }
      const est =
        job.estimatedHoursPerUnitOrSet ??
        job.spec.estimatedHoursPerUnitOrSet ??
        DEFAULT_CUSTOM_ITEM_HOURS_PER_UNIT
      const basis = job.estimateBasis ?? job.spec.estimateBasis ?? "per-unit"
      const calc = calculateJobEstimatedLaborHours({
        requestedQty: job.spec.requestedQty,
        estimatedHoursPerUnitOrSet: est,
        estimateBasis: basis,
      })
      if (calc.ok && calc.totalEstimatedLaborHours > 0) {
        combinedFabricationHours += calc.totalEstimatedLaborHours
        maxJobMinCrew = Math.max(
          maxJobMinCrew,
          job.spec.defaultSharedShiftMinCrew ?? 1,
        )
      }
    }

    const deficits = (opsState.deficitQueue ?? []).filter(
      (d) => d.eventId === input.eventId && d.status !== "Fulfilled",
    )
    for (const d of deficits) {
      const inv = inventoryById.get(d.assetId)
      const catVendor = inv
        ? vendors.find(
            (v) => v.category.toLowerCase() === inv.category.toLowerCase(),
          )
        : undefined
      const days = parseVendorLeadTimeDays(catVendor?.leadTime)
      if (days !== null && days > vendorLeadDays) vendorLeadDays = days
    }
  }

  // Custom fabrication items not yet materialized as Warehouse jobs (e.g. before client approval)
  for (const ci of input?.customItems ?? []) {
    if (ci.id && coveredCustomItemIds.has(ci.id)) continue
    const qty = Math.max(1, ci.quantity || 1)
    const calc = calculateJobEstimatedLaborHours({
      requestedQty: qty,
      estimatedHoursPerUnitOrSet:
        ci.estimatedHoursPerUnitOrSet ?? DEFAULT_CUSTOM_ITEM_HOURS_PER_UNIT,
      estimateBasis: ci.estimateBasis ?? "per-unit",
    })
    if (calc.ok && calc.totalEstimatedLaborHours > 0) {
      combinedFabricationHours += calc.totalEstimatedLaborHours
    }
  }

  let sharedCrewCapacity = 1
  if (combinedFabricationHours > 0) {
    const availableCrewCount = getAvailableGroundCrewAccounts().length
    sharedCrewCapacity = Math.max(
      1,
      assignedCrewEmails.size > 0 ? assignedCrewEmails.size : availableCrewCount,
      maxJobMinCrew,
    )
    const sharedPrepDays = Math.ceil(
      combinedFabricationHours /
        (DEFAULT_PRODUCTIVE_HOURS_PER_DAY * sharedCrewCapacity),
    )
    if (sharedPrepDays > preparationDays) preparationDays = sharedPrepDays
  }

  for (const req of input?.requirements ?? []) {
    if (req.quantity <= 0) continue
    const inv = inventoryById.get(req.assetId)
    if (!inv || inv.availableStock < req.quantity) {
      const catVendor = inv
        ? vendors.find(
            (v) => v.category.toLowerCase() === inv.category.toLowerCase(),
          )
        : undefined
      const days = parseVendorLeadTimeDays(catVendor?.leadTime)
      if (days !== null && days > vendorLeadDays) vendorLeadDays = days
    }
  }

  for (const rep of input?.replenishments ?? []) {
    const inv = inventoryById.get(rep.assetId)
    const catVendor = inv
      ? vendors.find(
          (v) => v.category.toLowerCase() === inv.category.toLowerCase(),
        )
      : undefined
    const days = parseVendorLeadTimeDays(catVendor?.leadTime)
    if (days !== null && days > vendorLeadDays) vendorLeadDays = days
  }

  for (const rental of input?.rentals ?? []) {
    if (rental.selected === false || !rental.vendorId) continue
    const vendor = vendorById.get(rental.vendorId)
    const days = parseVendorLeadTimeDays(vendor?.leadTime)
    if (days !== null && days > vendorLeadDays) vendorLeadDays = days
  }

  const bufferDays = qualityInspectionEnabled ? 0 : EVENT_SCHEDULING_BUFFER_DAYS
  return {
    todayKey,
    minStartDateKey: shiftManilaDateKey(todayKey, bufferDays),
    bufferDays,
    preEventDeadlineDays: PRE_EVENT_PRODUCTION_DEADLINE_DAYS,
    preparationDays,
    vendorLeadDays,
    combinedFabricationHours: Math.round(combinedFabricationHours * 100) / 100,
    sharedCrewCapacity,
  }
}

/**
 * Evaluates non-blocking Warehouse operational risks (production deadline,
 * shared-crew fabrication capacity, and vendor procurement lead time) around
 * an agreed event date without extending the Event Manager booking buffer.
 */
export function assessEventOperationalReadiness(
  eventDateKey: string,
  input?: EventSchedulingInput,
  opsState: OperationsStoreState = readOperationsStore(),
): EventOperationalReadiness {
  const metrics = computeEventSchedulingBuffer(input, opsState)
  const deadlineDateKey = computeProductionDeadlineDateKey(eventDateKey)
  const availablePrepDays =
    deadlineDateKey >= metrics.todayKey
      ? Math.max(
          0,
          Math.round(
            (new Date(`${deadlineDateKey}T12:00:00+08:00`).getTime() -
              new Date(`${metrics.todayKey}T12:00:00+08:00`).getTime()) /
              86_400_000,
          ) + 1,
        )
      : 0

  const warnings: WarehouseOperationalWarning[] = []
  if (input?.approvedAt) {
    const approvedDt = new Date(input.approvedAt)
    if (!Number.isNaN(approvedDt.getTime())) {
      const approvedDateKey = getManilaNowParts(approvedDt).dateKey
      if (
        eventDateKey <
        shiftManilaDateKey(approvedDateKey, metrics.bufferDays)
      ) {
        warnings.push({
          kind: "late-approval",
          message: `Late client approval (${approvedDateKey}): approved within the ${metrics.bufferDays}-day scheduling buffer for ${eventDateKey}.`,
        })
      }
    }
  }
  if (deadlineDateKey < metrics.todayKey || availablePrepDays < MIN_PREPARATION_DAYS) {
    warnings.push({
      kind: "deadline",
      message: `Production deadline (${deadlineDateKey}) is already at or past today (${metrics.todayKey}).`,
    })
  }
  if (
    metrics.combinedFabricationHours > 0 &&
    metrics.preparationDays > availablePrepDays
  ) {
    warnings.push({
      kind: "capacity",
      message: `Insufficient fabrication capacity: estimated ${metrics.preparationDays}d (${metrics.combinedFabricationHours}h across ${metrics.sharedCrewCapacity} crew) exceeds ${availablePrepDays}d available before ${deadlineDateKey}.`,
    })
  }
  if (metrics.vendorLeadDays > 0) {
    const orderByDateKey = shiftManilaDateKey(eventDateKey, -metrics.vendorLeadDays)
    if (orderByDateKey < metrics.todayKey) {
      warnings.push({
        kind: "procurement",
        message: `Procurement delay risk: ${metrics.vendorLeadDays}d vendor lead time required ordering by ${orderByDateKey}.`,
      })
    }
  }

  return {
    todayKey: metrics.todayKey,
    eventDateKey,
    deadlineDateKey,
    availablePrepDays,
    preparationDays: metrics.preparationDays,
    vendorLeadDays: metrics.vendorLeadDays,
    combinedFabricationHours: metrics.combinedFabricationHours,
    sharedCrewCapacity: metrics.sharedCrewCapacity,
    warnings,
  }
}
