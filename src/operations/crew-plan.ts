import type { AccountIdentityRef, AccountLookup } from "../auth/identity"
import { MANILA_TIME_ZONE } from "../auth/manilaTime"
import {
  currentAccountLookup,
  matchesAccountListRef,
  matchesAccountRef,
  toActorIdentityRef,
} from "./identity-helpers"
import { parseManilaDateTimeMs } from "./staffing-calculator"
import type {
  FabricationJob,
  OperationsStoreState,
  WarehouseOrderRequest,
  ShiftScheduleWindow,
} from "./types"

const MANILA_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: MANILA_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

export function toManilaDateKey(input?: string | null): string {
  if (!input || typeof input !== "string") return ""
  const trimmed = input.trim()
  if (!trimmed) return ""
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed
  if (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(trimmed) &&
    !/[zZ]|[+-]\d{2}:\d{2}$/.test(trimmed)
  ) {
    return trimmed.slice(0, 10)
  }
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) return ""
  return MANILA_DATE_FMT.format(new Date(ms))
}

function enumerateManilaDays(
  startRaw?: string | null,
  endRaw?: string | null,
): string[] {
  const start = toManilaDateKey(startRaw)
  const end = toManilaDateKey(endRaw) || start
  if (!start || !end || start > end) return []
  const startMs = Date.parse(`${start}T12:00:00+08:00`)
  const endMs = Date.parse(`${end}T12:00:00+08:00`)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
    return []
  }
  const days: string[] = []
  for (let t = startMs, guard = 0; t <= endMs && guard < 3660; t += 86400000, guard++) {
    days.push(MANILA_DATE_FMT.format(new Date(t)))
  }
  return days
}

function isShiftLinkedAssignmentValid(
  order: WarehouseOrderRequest,
  job: FabricationJob | undefined,
  shift: ShiftScheduleWindow,
  actorRef: AccountIdentityRef,
  lookup: AccountLookup,
): boolean {
  if (job) {
    const linked = (job.assignments ?? []).find((a) => a.id === shift.assignmentId)
    if (
      linked &&
      !matchesAccountRef(
        { accountId: linked.crewAccountId, email: linked.crewEmail },
        actorRef,
        lookup,
      )
    ) {
      return false
    }
    return true
  }
  const linkedLegacy = order.crewAssignments.find(
    (a) => a.id === shift.assignmentId,
  )
  if (
    linkedLegacy &&
    (Boolean(linkedLegacy.cancelledAt) ||
      !matchesAccountRef(
        { accountId: linkedLegacy.crewAccountId, email: linkedLegacy.crewEmail },
        actorRef,
        lookup,
      ))
  ) {
    return false
  }
  const linkedEvent = (order.eventAssignments ?? []).find(
    (a) => a.id === shift.assignmentId,
  )
  if (
    linkedEvent &&
    !matchesAccountRef(
      { accountId: linkedEvent.crewAccountId, email: linkedEvent.crewEmail },
      actorRef,
      lookup,
    )
  ) {
    return false
  }
  return true
}

function isAssignedToProductionJobScope(
  job: FabricationJob,
  actorRef: AccountIdentityRef,
  lookup: AccountLookup,
): boolean {
  return (
    matchesAccountListRef(
      {
        accountIds: job.participantAccountIds,
        emails: job.participantEmails,
      },
      actorRef,
      lookup,
    ) ||
    matchesAccountListRef(
      {
        accountIds: job.assignedCrewAccountIds,
        emails: job.assignedCrewEmails,
      },
      actorRef,
      lookup,
    ) ||
    matchesAccountRef(
      {
        accountId: job.productionLeadAccountId ?? job.inheritedLeadAccountId,
        email: job.productionLeadEmail ?? job.inheritedLeadEmail,
      },
      actorRef,
      lookup,
    )
  )
}

export function isCrewPlanConfirmedForEmail(
  state: OperationsStoreState,
  order: WarehouseOrderRequest,
  workerEmailOrRef: string | AccountIdentityRef,
): boolean {
  const actorRef = toActorIdentityRef(workerEmailOrRef)
  if (!actorRef.accountId && !actorRef.email?.trim()) return false
  const eventJobs: FabricationJob[] = state.fabricationJobs.filter(
    (j) => j.eventId === order.eventId,
  )
  const planConfirmed =
    eventJobs.length > 0
      ? eventJobs.every((j) => Boolean(j.productionWindow?.confirmed))
      : (order.eventRoster ?? []).some((r) => !r.removedAt) &&
        (Boolean(order.teamLeadAccountId ?? order.teamLeadEmail) ||
          (order.eventSchedules ?? []).some((s) => s.status === "scheduled"))
  if (!planConfirmed) return false

  const inJob = eventJobs.some(
    (j) =>
      (j.assignments ?? []).some((a) =>
        matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef),
      ) ||
      matchesAccountListRef(
        {
          accountIds: j.participantAccountIds,
          emails: j.participantEmails,
        },
        actorRef,
      ) ||
      matchesAccountListRef(
        {
          accountIds: j.assignedCrewAccountIds,
          emails: j.assignedCrewEmails,
        },
        actorRef,
      ) ||
      (j.schedules ?? []).some(
        (s) =>
          s.status === "scheduled" &&
          matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, actorRef),
      ) ||
      matchesAccountRef(
        {
          accountId: j.productionLeadAccountId ?? j.inheritedLeadAccountId,
          email: j.productionLeadEmail ?? j.inheritedLeadEmail,
        },
        actorRef,
      ),
  )
  return inJob || isOnsiteWorker(order, actorRef)
}

export function shiftDays(shift: ShiftScheduleWindow) {
  if (shift.status !== "scheduled") return []
  const entries = Object.entries(shift.dailyProductiveHoursByManilaDate ?? {})
  if (entries.length > 0) {
    return Array.from(
      new Set(
        entries
          .filter(
            ([, hrs]) =>
              typeof hrs === "number" && Number.isFinite(hrs) && hrs > 0,
          )
          .map(([key]) => toManilaDateKey(key))
          .filter(Boolean),
      ),
    )
  }
  const fallback = toManilaDateKey(shift.startDateTime)
  return fallback ? [fallback] : []
}

export function isOnsiteWorker(
  order: WarehouseOrderRequest,
  emailOrRef: string | AccountIdentityRef,
  options?: { ignoreRosterRemoval?: boolean; lookup?: AccountLookup },
) {
  const lookup = options?.lookup ?? currentAccountLookup()
  const actorRef = toActorIdentityRef(emailOrRef, lookup)
  if (!actorRef.accountId && !actorRef.email?.trim()) return false
  const matchingRoster = (order.eventRoster ?? []).filter((r) =>
    matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, actorRef, lookup),
  )
  const member = matchingRoster.find((r) => !r.removedAt) ?? matchingRoster[0]
  if (!options?.ignoreRosterRemoval && member?.removedAt) return false
  const matchesLead = matchesAccountRef(
    { accountId: order.teamLeadAccountId, email: order.teamLeadEmail },
    actorRef,
    lookup,
  )
  const matchingLegacy = order.crewAssignments.filter((a) =>
    matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef, lookup),
  )
  const hasActiveLegacy = matchingLegacy.some((a) => !a.cancelledAt)
  const hasCancelledLegacyOnly = matchingLegacy.length > 0 && !hasActiveLegacy
  const hasActiveEventAssignment = Boolean(
    order.eventAssignments?.some((a) =>
      matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef, lookup),
    ),
  )
  const hasActiveSchedule = Boolean(
    order.eventSchedules?.some(
      (a) =>
        a.status === "scheduled" &&
        isShiftLinkedAssignmentValid(order, undefined, a, actorRef, lookup) &&
        matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef, lookup),
    ),
  )
  if (hasCancelledLegacyOnly && !matchesLead && !hasActiveEventAssignment && !hasActiveSchedule) {
    return false
  }
  if (member?.onsite !== undefined) return member.onsite || matchesLead
  // Older onsite-only plans stored only the combined roster and lead.
  if (
    member &&
    !hasCancelledLegacyOnly &&
    (order.teamLeadAccountId || order.teamLeadEmail) &&
    !order.customSpecs.length &&
    !order.eventAssignments?.length &&
    !order.eventSchedules?.length
  )
    return true
  return Boolean(
    matchesLead ||
      hasActiveEventAssignment ||
      hasActiveLegacy ||
      hasActiveSchedule,
  )
}

// Explicit shifts take priority. Plans made in Crew & Scheduling can have
// confirmed dates without individual timed shifts.
export function crewWorkDays(
  order: WarehouseOrderRequest,
  emailOrRef: string | AccountIdentityRef,
  job?: FabricationJob,
  options?: { ignoreRosterRemoval?: boolean; lookup?: AccountLookup },
) {
  const lookup = options?.lookup ?? currentAccountLookup()
  const actorRef = toActorIdentityRef(emailOrRef, lookup)
  if (!job && !isOnsiteWorker(order, actorRef, { ...options, lookup })) return []
  const shifts = ((job ? job.schedules : order.eventSchedules) ?? []).filter(
    (s) => matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, actorRef, lookup),
  )
  if (shifts.length) {
    return Array.from(
      new Set(
        shifts
          .filter((s) => isShiftLinkedAssignmentValid(order, job, s, actorRef, lookup))
          .flatMap(shiftDays),
      ),
    )
  }
  if (
    job &&
    (!job.productionWindow?.confirmed ||
      !isAssignedToProductionJobScope(job, actorRef, lookup))
  ) {
    return []
  }
  const start = job
    ? job.productionWindow!.startDate
    : order.startDateTime
  const end = job
    ? job.productionWindow!.deadlineDate
    : order.endDateTime
  return enumerateManilaDays(start, end)
}

/**
 * Canonical attendance eligibility check shared by manager-entered and lead-entered
 * attendance workflows. Enforces effective roster removal dates, cancelled
 * assignments/schedules, and consistent Asia/Manila workday calculation.
 */
export function evaluateAttendanceEligibility(params: {
  order: WarehouseOrderRequest
  job?: FabricationJob
  workerRef: AccountIdentityRef
  dateKey: string
  lookup?: AccountLookup
}): { eligible: true } | { eligible: false; reason: string } {
  const { order, job, dateKey } = params
  const lookup = params.lookup ?? currentAccountLookup()
  const workerRef = toActorIdentityRef(params.workerRef, lookup)

  const matchingRoster = (order.eventRoster ?? []).filter((r) =>
    matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, workerRef, lookup),
  )
  const activeRosterEntry = matchingRoster.find((r) => !r.removedAt)
  const removedEntries = matchingRoster.filter((r) => Boolean(r.removedAt))
  const isRemovedFromRoster = !activeRosterEntry && removedEntries.length > 0

  if (isRemovedFromRoster) {
    const latestRemovedAt = removedEntries.reduce((latest, entry) => {
      if (!latest) return entry.removedAt!
      const tCur = Date.parse(entry.removedAt!)
      const tLat = Date.parse(latest)
      if (Number.isFinite(tCur) && Number.isFinite(tLat)) {
        return tCur > tLat ? entry.removedAt! : latest
      }
      return entry.removedAt! > latest ? entry.removedAt! : latest
    }, "")
    const removalMs = Date.parse(latestRemovedAt)
    const removalDateKey = toManilaDateKey(latestRemovedAt)

    if (removalDateKey && dateKey > removalDateKey) {
      return {
        eligible: false,
        reason: "Crew member is not scheduled or assigned for attendance on this date.",
      }
    }

    if (removalDateKey && dateKey === removalDateKey) {
      const hasPreRemovalShift = ((job ? job.schedules : order.eventSchedules) ?? []).some(
        (s) => {
          if (s.status !== "scheduled") return false
          if (!matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, workerRef, lookup)) {
            return false
          }
          if (!isShiftLinkedAssignmentValid(order, job, s, workerRef, lookup)) {
            return false
          }
          if (!shiftDays(s).includes(dateKey)) return false
          const sStartMs = parseManilaDateTimeMs(s.startDateTime)
          return sStartMs !== null && Number.isFinite(removalMs) && sStartMs < removalMs
        },
      )
      if (!hasPreRemovalShift) {
        return {
          eligible: false,
          reason: "Crew member is not scheduled or assigned for attendance on this date.",
        }
      }
    }

    // Historical date before (or shift started strictly before) effective removal.
    if (job) {
      const workDays = crewWorkDays(order, workerRef, job, { ignoreRosterRemoval: true, lookup })
      if (workDays.includes(dateKey)) return { eligible: true }
      const hasNoJobShifts = !((job.schedules ?? []).some((s) =>
        matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, workerRef, lookup),
      ))
      const hadJobAssignment = (job.assignments ?? []).some((a) =>
        matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, workerRef, lookup),
      )
      if (
        hasNoJobShifts &&
        hadJobAssignment &&
        job.productionWindow?.confirmed &&
        enumerateManilaDays(job.productionWindow.startDate, job.productionWindow.deadlineDate).includes(dateKey)
      ) {
        return { eligible: true }
      }
      return {
        eligible: false,
        reason: "Crew member is not scheduled or assigned for attendance on this date.",
      }
    }

    const onsiteDays = crewWorkDays(order, workerRef, undefined, {
      ignoreRosterRemoval: true,
      lookup,
    })
    return onsiteDays.includes(dateKey)
      ? { eligible: true }
      : {
          eligible: false,
          reason: "Crew member is not scheduled or assigned for attendance on this date.",
        }
  }

  if (job) {
    const hasRosteredCrewList =
      (job.participantEmails?.length ?? 0) > 0 ||
      (job.assignedCrewEmails?.length ?? 0) > 0
    const hasActiveJobAssignment = (job.assignments ?? []).some((a) =>
      matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, workerRef, lookup),
    )
    if (
      hasRosteredCrewList &&
      !isAssignedToProductionJobScope(job, workerRef, lookup) &&
      !hasActiveJobAssignment
    ) {
      return {
        eligible: false,
        reason: "Crew member is not scheduled or assigned for attendance on this date.",
      }
    }
  }

  const workDays = crewWorkDays(order, workerRef, job, { lookup })
  if (!workDays.includes(dateKey)) {
    return {
      eligible: false,
      reason: "Crew member is not scheduled or assigned for attendance on this date.",
    }
  }
  return { eligible: true }
}
