import {
  normalizeAccountId,
  resolveAccountByEmailUnambiguously,
  type AccountLookup,
} from "../../../auth/identity"
import {
  currentAccountLookup,
  matchesAccountRef,
} from "../../../operations/identity-helpers"
import {
  isCrewPlanConfirmedForEmail,
  isOnsiteWorker,
} from "../../../operations/crew-plan"
import { calculateGuestBasedEventStaffing } from "../../../operations/staffing-calculator"
import { MANILA_TIME_ZONE } from "../../../auth/manilaTime"
import {
  DEFAULT_PRODUCTIVE_HOURS_PER_DAY,
  calculateJobEstimatedLaborHours,
  resolveLeaveCrewAccount,
  type CrewAccountRef,
  type EstimateBasis,
  type FabricationJob,
  type LeaveLetterRecord,
  type OperationsStoreState,
  type ShiftScheduleWindow,
  type WarehouseOrderRequest,
  type WorkerContributionLog,
} from "../../../operations/store"

export function normalizeCrewEmail(email: unknown): string {
  return typeof email === "string" ? email.trim().toLowerCase() : ""
}

function resolveAuthoritativeCrewKey(
  ref: { accountId?: unknown; email?: unknown },
  lookup: AccountLookup,
): { accountId: number | null; email: string } {
  const explicitId = normalizeAccountId(ref.accountId as number | string | null | undefined)
  const rawEmail = normalizeCrewEmail(ref.email)
  if (explicitId !== null) {
    const acc = lookup.byId.get(explicitId)
    return {
      accountId: explicitId,
      email: acc ? normalizeCrewEmail(acc.email) : rawEmail,
    }
  }
  if (!rawEmail) return { accountId: null, email: "" }
  const resolved = resolveAccountByEmailUnambiguously(rawEmail, lookup)
  if (resolved) {
    return { accountId: resolved.id, email: normalizeCrewEmail(resolved.email) }
  }
  // If this email is a known historical email now reused by a different account, do not attribute it.
  if (lookup.historicalByEmail.has(rawEmail)) {
    return { accountId: null, email: "" }
  }
  return { accountId: null, email: rawEmail }
}

export function getValidApprovedLeaves(
  leaveLetters?: ReadonlyArray<Partial<LeaveLetterRecord>> | null,
  availableCrew?: ReadonlyArray<CrewAccountRef>,
): ApprovedLeaveSummary[] {
  if (!Array.isArray(leaveLetters)) return []
  const valid: ApprovedLeaveSummary[] = []
  for (const letter of leaveLetters) {
    if (!letter || letter.status !== "Approved") continue
    let crewEmail = normalizeCrewEmail(letter.crewEmail)
    let crewAccountId =
      String(letter.crewAccountId ?? "").trim() || undefined
    if (availableCrew) {
      const resolution = resolveLeaveCrewAccount(letter, availableCrew)
      if (!resolution.resolved) continue
      crewAccountId = resolution.accountId
      crewEmail = resolution.crewEmail
    } else if (!crewEmail && !crewAccountId) {
      continue
    }
    const startDate =
      typeof letter.startDate === "string" && letter.startDate.trim()
        ? letter.startDate.trim()
        : typeof letter.requestedStart === "string"
          ? letter.requestedStart.trim()
          : ""
    const endDate =
      typeof letter.endDate === "string" && letter.endDate.trim()
        ? letter.endDate.trim()
        : typeof letter.requestedEnd === "string"
          ? letter.requestedEnd.trim()
          : ""
    if (!startDate || !endDate || startDate > endDate) continue
    const reason =
      typeof letter.decisionNote === "string" && letter.decisionNote.trim()
        ? letter.decisionNote
        : typeof letter.message === "string"
          ? letter.message
          : undefined
    valid.push({
      ...(typeof letter.id === "string" && letter.id ? { id: letter.id } : {}),
      ...(crewAccountId ? { crewAccountId } : {}),
      crewEmail,
      startDate,
      endDate,
      ...(reason ? { reason } : {}),
    })
  }
  return valid
}

const CA_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: MANILA_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})
const TILE_DAY_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA_TIME_ZONE,
  day: "numeric",
})
const TILE_MONTH_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA_TIME_ZONE,
  month: "short",
})
const SHORT_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA_TIME_ZONE,
  month: "short",
  day: "numeric",
  year: "numeric",
})
const SHORT_DATE_WEEKDAY_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA_TIME_ZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
})
const MONTH_DAY_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA_TIME_ZONE,
  month: "short",
  day: "numeric",
})
const WEEKDAY_SHORT_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA_TIME_ZONE,
  weekday: "short",
})
const WEEKDAY_NARROW_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA_TIME_ZONE,
  weekday: "narrow",
})

export function getOnsiteGuestRange(
  pax: number,
): {
  minCrew: number
  maxCrew: number
  rangeLabel: string
} {
  const { minCrew, maxCrew } = calculateGuestBasedEventStaffing(pax)
  return {
    minCrew,
    maxCrew,
    rangeLabel: minCrew === maxCrew ? `${minCrew}` : `${minCrew} to ${maxCrew}`,
  }
}

export function clampOnsiteCrewCount(
  rawCount: number,
  bounds: { minCrew: number; maxCrew: number },
): number {
  const floored = Math.floor(rawCount)
  if (!Number.isFinite(floored)) return bounds.minCrew
  return Math.min(bounds.maxCrew, Math.max(bounds.minCrew, floored))
}

export function getManilaTodayKey(): string {
  return CA_FMT.format(new Date())
}

export function extractManilaDateKey(isoOrDateTime?: string | null): string {
  if (!isoOrDateTime) return ""
  const trimmed = isoOrDateTime.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed
  if (
    /^\d{4}-\d{2}-\d{2}T/.test(trimmed) &&
    !/[zZ]|[+-]\d{2}:\d{2}$/.test(trimmed)
  ) {
    return trimmed.slice(0, 10)
  }
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return trimmed.slice(0, 10)
  return CA_FMT.format(parsed)
}

export function shiftManilaDateKey(dateKey: string, deltaDays: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey
  const ms = new Date(`${dateKey}T12:00:00+08:00`).getTime()
  if (Number.isNaN(ms)) return dateKey
  return CA_FMT.format(new Date(ms + deltaDays * 86_400_000))
}

export function inclusiveManilaDays(
  startDate: string,
  endDate: string,
): number {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(endDate)
  ) {
    return 0
  }
  if (startDate > endDate) return 0
  const startMs = new Date(`${startDate}T12:00:00+08:00`).getTime()
  const endMs = new Date(`${endDate}T12:00:00+08:00`).getTime()
  return Math.floor((endMs - startMs) / 86_400_000) + 1
}

export type DateTileLabel = {
  day: string
  month: string
}

export function formatManilaDateTile(dateKey: string): DateTileLabel {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return { day: "--", month: "---" }
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  return {
    day: TILE_DAY_FMT.format(d),
    month: TILE_MONTH_FMT.format(d).toUpperCase(),
  }
}

export function formatManilaShortDate(
  dateKey: string,
  includeWeekday = false,
): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey || "Not set"
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  return (includeWeekday ? SHORT_DATE_WEEKDAY_FMT : SHORT_DATE_FMT).format(d)
}

export function formatManilaMonthDay(dateKey: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey || "Not set"
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  return MONTH_DAY_FMT.format(d)
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return "?"
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase()
}

export type ConfirmedOnsiteLeaveOverlap = {
  crewEmail: string
  crewName: string
  roleLabel: "Onsite lead" | "Onsite crew"
  affectedDates: string[]
  affectedDatesLabel: string
  leaveStartDate: string
  leaveEndDate: string
}

function enumerateManilaRange(startDate: string, endDate: string): string[] {
  const s = extractManilaDateKey(startDate)
  const e = extractManilaDateKey(endDate) || s
  if (!s) return []
  if (e < s) return [s]
  const days: string[] = []
  let cur = s
  let guard = 0
  while (cur <= e && guard < 366) {
    days.push(cur)
    const next = shiftManilaDateKey(cur, 1)
    if (next === cur) break
    cur = next
    guard += 1
  }
  return days
}

function formatManilaOverlapDates(dates: ReadonlyArray<string>): string {
  if (dates.length === 0) return ""
  if (dates.length === 1) return formatManilaShortDate(dates[0])
  const first = dates[0]
  const last = dates[dates.length - 1]
  if (inclusiveManilaDays(first, last) === dates.length) {
    return `${formatManilaShortDate(first)} – ${formatManilaShortDate(last)}`
  }
  return dates.map((d) => formatManilaShortDate(d)).join(", ")
}

export function getConfirmedOnsiteLeaveOverlaps(
  state: OperationsStoreState,
  order: WarehouseOrderRequest | undefined,
  availableCrew: ReadonlyArray<CrewAccountRef> = [],
): ConfirmedOnsiteLeaveOverlap[] {
  if (!order) return []
  const approvedLeaves = getValidApprovedLeaves(
    state.leaveLetters,
    availableCrew.length > 0 ? availableCrew : undefined,
  )
  if (approvedLeaves.length === 0) return []

  const crewNameByEmail = new Map<string, string>()
  for (const c of availableCrew) {
    const key = normalizeCrewEmail(c.email)
    if (key && c.name) crewNameByEmail.set(key, c.name)
  }
  for (const r of order.eventRoster ?? []) {
    const key = normalizeCrewEmail(r.crewEmail)
    if (key && r.crewName && !crewNameByEmail.has(key)) {
      crewNameByEmail.set(key, r.crewName)
    }
  }
  if (order.teamLeadEmail && order.teamLeadName) {
    const key = normalizeCrewEmail(order.teamLeadEmail)
    if (key && !crewNameByEmail.has(key)) {
      crewNameByEmail.set(key, order.teamLeadName)
    }
  }

  const candidateEmails = new Set<string>()
  for (const r of order.eventRoster ?? []) {
    if (!r.removedAt) {
      const key = normalizeCrewEmail(r.crewEmail)
      if (key) candidateEmails.add(key)
    }
  }
  if (order.teamLeadEmail) {
    const key = normalizeCrewEmail(order.teamLeadEmail)
    if (key) candidateEmails.add(key)
  }
  for (const a of order.eventAssignments ?? []) {
    const key = normalizeCrewEmail(a.crewEmail)
    if (key) candidateEmails.add(key)
  }
  for (const a of order.crewAssignments ?? []) {
    const key = normalizeCrewEmail(a.crewEmail)
    if (key) candidateEmails.add(key)
  }
  for (const s of order.eventSchedules ?? []) {
    if (s.status === "scheduled") {
      const key = normalizeCrewEmail(s.crewEmail)
      if (key) candidateEmails.add(key)
    }
  }

  const eventFallbackDays = enumerateManilaRange(
    order.startDateTime,
    order.endDateTime,
  )
  const leadEmail = normalizeCrewEmail(order.teamLeadEmail)
  const overlaps: ConfirmedOnsiteLeaveOverlap[] = []

  for (const email of candidateEmails) {
    if (!isCrewPlanConfirmedForEmail(state, order, email)) continue
    if (!isOnsiteWorker(order, email)) continue

    const shifts = (order.eventSchedules ?? []).filter(
      (s) => s.status === "scheduled" && normalizeCrewEmail(s.crewEmail) === email,
    )
    const assignedDateSet = new Set<string>()
    if (shifts.length > 0) {
      for (const s of shifts) {
        const manilaKeys = Object.keys(s.dailyProductiveHoursByManilaDate ?? {})
          .map((k) => extractManilaDateKey(k))
          .filter(Boolean)
        if (manilaKeys.length > 0) {
          for (const d of manilaKeys) assignedDateSet.add(d)
        } else {
          for (const d of enumerateManilaRange(s.startDateTime, s.endDateTime)) {
            assignedDateSet.add(d)
          }
        }
      }
    } else {
      for (const d of eventFallbackDays) assignedDateSet.add(d)
    }

    if (assignedDateSet.size === 0) continue

    const matchingLeaves = approvedLeaves.filter(
      (l) => normalizeCrewEmail(l.crewEmail) === email,
    )
    if (matchingLeaves.length === 0) continue

    const affectedSet = new Set<string>()
    let leaveStartDate = ""
    let leaveEndDate = ""
    for (const leave of matchingLeaves) {
      const lStart = extractManilaDateKey(leave.startDate)
      const lEnd = extractManilaDateKey(leave.endDate)
      if (!lStart || !lEnd) continue
      let hitThisLeave = false
      for (const d of assignedDateSet) {
        if (d >= lStart && d <= lEnd) {
          affectedSet.add(d)
          hitThisLeave = true
        }
      }
      if (hitThisLeave) {
        if (!leaveStartDate || lStart < leaveStartDate) leaveStartDate = lStart
        if (!leaveEndDate || lEnd > leaveEndDate) leaveEndDate = lEnd
      }
    }

    if (affectedSet.size === 0) continue
    const affectedDates = Array.from(affectedSet).sort()
    overlaps.push({
      crewEmail: email,
      crewName: crewNameByEmail.get(email) ?? email,
      roleLabel: email === leadEmail ? "Onsite lead" : "Onsite crew",
      affectedDates,
      affectedDatesLabel: formatManilaOverlapDates(affectedDates),
      leaveStartDate,
      leaveEndDate,
    })
  }

  return overlaps.sort((a, b) => a.crewName.localeCompare(b.crewName))
}

export function isProductionWorkStarted(
  jobs: ReadonlyArray<FabricationJob>,
): boolean {
  return jobs.some(
    (job) =>
      job.status === "In Production" ||
      job.status === "Awaiting Verification" ||
      job.status === "Needs Correction" ||
      job.status === "Ready to Load" ||
      (job.assignments ?? []).some((a) => Boolean(a.startedAt)) ||
      (job.contributions ?? []).length > 0,
  )
}

export type EventPlanningStatus = "Received" | "Planned" | "Confirmed"

export function getEventPlanningStatus(
  order: WarehouseOrderRequest,
  jobs: ReadonlyArray<FabricationJob>,
): EventPlanningStatus {
  const activeRoster = (order.eventRoster ?? []).filter((r) => !r.removedAt)
  if (jobs.length === 0) {
    const hasOnsitePlan =
      activeRoster.length > 0 &&
      (Boolean(order.teamLeadEmail) ||
        (order.eventSchedules ?? []).some((s) => s.status === "scheduled"))
    return hasOnsitePlan ? "Confirmed" : "Received"
  }
  const allConfirmed = jobs.every((j) => Boolean(j.productionWindow?.confirmed))
  if (allConfirmed) return "Confirmed"
  const anyStartedDraft =
    jobs.some((j) => Boolean(j.productionWindow?.startDate)) ||
    activeRoster.length > 0
  return anyStartedDraft ? "Planned" : "Received"
}

export function getJobHoursAndCrew(
  job: FabricationJob,
  estHoursInput: number | undefined,
  basis: EstimateBasis,
  minCrew: number,
  productionDays: number,
): {
  totalHours: number
  neededCrew: number
  validHours: boolean
} {
  const calc = calculateJobEstimatedLaborHours({
    requestedQty: job.spec.requestedQty,
    estimatedHoursPerUnitOrSet: estHoursInput,
    estimateBasis: basis,
  })
  if (!calc.ok) {
    return {
      totalHours: 0,
      neededCrew: Math.max(1, minCrew),
      validHours: false,
    }
  }
  const safeDays = Math.max(1, productionDays)
  const hoursCrew = Math.max(
    1,
    Math.ceil(
      calc.totalEstimatedLaborHours /
      (DEFAULT_PRODUCTIVE_HOURS_PER_DAY * safeDays),
    ),
  )
  return {
    totalHours: calc.totalEstimatedLaborHours,
    neededCrew: Math.max(hoursCrew, Math.max(1, minCrew)),
    validHours: true,
  }
}

export type ApprovedLeaveInput = {
  crewAccountId?: unknown
  crewEmail?: unknown
  startDate?: unknown
  endDate?: unknown
}

export type CrewBookingInfo = {
  eventId: string
  eventTitle: string
  roleLabel: string
  startDate: string
  endDate: string
}

function rangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  if (!aStart || !aEnd || !bStart || !bEnd) return false
  return aStart <= bEnd && aEnd >= bStart
}

function addBooking(
  map: Map<string, CrewBookingInfo[]>,
  email: unknown,
  booking: CrewBookingInfo,
) {
  const key = normalizeCrewEmail(email)
  if (!key) return
  const existing = map.get(key) ?? []
  if (
    !existing.some(
      (b) =>
        b.eventId === booking.eventId &&
        b.roleLabel === booking.roleLabel &&
        b.startDate === booking.startDate &&
        b.endDate === booking.endDate,
    )
  ) {
    existing.push(booking)
    map.set(key, existing)
  }
}

export function getCrewBookingsForRange(
  state: OperationsStoreState,
  rangeStart: string,
  rangeEnd: string,
  excludeEventId?: string,
  approvedLeaves: ReadonlyArray<ApprovedLeaveInput> = [],
): Map<string, CrewBookingInfo[]> {
  const lookup = currentAccountLookup()
  const bookings = new Map<string, CrewBookingInfo[]>()
  const orderMap = new Map(state.orderRequests.map((o) => [o.eventId, o]))
  const eventTitleMap = new Map(
    state.orderRequests.map((o) => [o.eventId, o.eventTitle]),
  )

  for (const leave of approvedLeaves) {
    if (!leave) continue
    const email = resolveAuthoritativeCrewKey(
      { accountId: leave.crewAccountId, email: leave.crewEmail },
      lookup,
    ).email
    const startDate =
      typeof leave.startDate === "string" ? leave.startDate.trim() : ""
    const endDate =
      typeof leave.endDate === "string" ? leave.endDate.trim() : ""
    if (!email || !startDate || !endDate || startDate > endDate) continue
    if (rangesOverlap(startDate, endDate, rangeStart, rangeEnd)) {
      addBooking(bookings, email, {
        eventId: `leave-${startDate}`,
        eventTitle: "Approved Leave",
        roleLabel: "Approved Leave",
        startDate,
        endDate,
      })
    }
  }

  for (const order of state.orderRequests) {
    if (excludeEventId && order.eventId === excludeEventId) continue
    const eventDay = extractManilaDateKey(order.startDateTime)
    const eventEndDay = extractManilaDateKey(order.endDateTime) || eventDay

    for (const shift of order.eventSchedules ?? []) {
      if (shift.status !== "scheduled") continue
      const email = resolveAuthoritativeCrewKey(
        { accountId: shift.crewAccountId, email: shift.crewEmail },
        lookup,
      ).email
      if (!email) continue
      const sStart = extractManilaDateKey(shift.startDateTime)
      const sEnd = extractManilaDateKey(shift.endDateTime) || sStart
      if (rangesOverlap(sStart, sEnd, rangeStart, rangeEnd)) {
        addBooking(bookings, email, {
          eventId: order.eventId,
          eventTitle: order.eventTitle,
          roleLabel: shift.activityType,
          startDate: sStart,
          endDate: sEnd,
        })
      }
    }

    const activeRoster = (order.eventRoster ?? []).filter(
      (r) => !r.removedAt && isOnsiteWorker(order, { accountId: r.crewAccountId, email: r.crewEmail }),
    )
    const loadingDay = extractManilaDateKey(order.scheduledWarehouseLoadingAt)
    if (loadingDay && loadingDay < eventDay && rangesOverlap(loadingDay, loadingDay, rangeStart, rangeEnd)) {
      for (const member of activeRoster) {
        const email = resolveAuthoritativeCrewKey(
          { accountId: member.crewAccountId, email: member.crewEmail },
          lookup,
        ).email
        if (!email) continue
        addBooking(bookings, email, {
          eventId: order.eventId, eventTitle: order.eventTitle,
          roleLabel: "Dispatch loading", startDate: loadingDay, endDate: loadingDay,
        })
      }
    }
    if (
      activeRoster.length > 0 &&
      eventDay &&
      rangesOverlap(eventDay, eventEndDay, rangeStart, rangeEnd)
    ) {
      for (const member of activeRoster) {
        const email = resolveAuthoritativeCrewKey(
          { accountId: member.crewAccountId, email: member.crewEmail },
          lookup,
        ).email
        if (!email) continue
        addBooking(bookings, email, {
          eventId: order.eventId,
          eventTitle: order.eventTitle,
          roleLabel: matchesAccountRef(
            { accountId: order.teamLeadAccountId, email: order.teamLeadEmail },
            { accountId: member.crewAccountId, email: member.crewEmail },
            lookup,
          )
            ? "Onsite Lead"
            : "Onsite Roster",
          startDate: eventDay,
          endDate: eventEndDay,
        })
      }
    }
  }

  for (const job of state.fabricationJobs) {
    if (excludeEventId && job.eventId === excludeEventId) continue
    const linkedOrder = orderMap.get(job.eventId)
    const eventTitle = linkedOrder?.eventTitle ?? job.eventTitle
    const evEnd =
      extractManilaDateKey(linkedOrder?.endDateTime) ||
      extractManilaDateKey(linkedOrder?.startDateTime)
    if (job.productionWindow?.confirmed) {
      const wStart = job.productionWindow.startDate
      const wEnd = job.productionWindow.deadlineDate
      if (rangesOverlap(wStart, wEnd, rangeStart, rangeEnd)) {
        const targetEmails = new Set<string>()
        const collectRefs = (ids: readonly (number | undefined)[] | undefined, emails: readonly string[] | undefined) => {
          if (ids && ids.length > 0) {
            for (const id of ids) {
              const email = resolveAuthoritativeCrewKey({ accountId: id }, lookup).email
              if (email) targetEmails.add(email)
            }
          } else {
            for (const rawEmail of emails ?? []) {
              const email = resolveAuthoritativeCrewKey({ email: rawEmail }, lookup).email
              if (email) targetEmails.add(email)
            }
          }
        }
        collectRefs(job.participantAccountIds, job.participantEmails)
        collectRefs(job.assignedCrewAccountIds, job.assignedCrewEmails)
        if (job.productionLeadAccountId || job.productionLeadEmail) {
          const leadEmail = resolveAuthoritativeCrewKey(
            { accountId: job.productionLeadAccountId, email: job.productionLeadEmail },
            lookup,
          ).email
          if (leadEmail) targetEmails.add(leadEmail)
        }
        for (const email of targetEmails) {
          addBooking(bookings, email, {
            eventId: job.eventId,
            eventTitle,
            roleLabel: `Production (${job.spec.name})`,
            startDate: wStart,
            endDate: wEnd,
          })
        }
      }
    }
    for (const shift of job.schedules ?? []) {
      if (shift.status !== "scheduled") continue
      const email = resolveAuthoritativeCrewKey(
        { accountId: shift.crewAccountId, email: shift.crewEmail },
        lookup,
      ).email
      if (!email) continue
      const sStart = extractManilaDateKey(shift.startDateTime)
      const sEnd = extractManilaDateKey(shift.endDateTime) || sStart
      if (rangesOverlap(sStart, sEnd, rangeStart, rangeEnd)) {
        addBooking(bookings, email, {
          eventId: job.eventId,
          eventTitle,
          roleLabel: `Production shift (${job.spec.name})`,
          startDate: sStart,
          endDate: sEnd,
        })
      }
    }
  }

  return bookings
}

export type AutoAssignPreviewResult = {
  jobParticipants: Record<string, string[]>
  jobLeads: Record<string, string>
  onsiteEmails: string[]
  onsiteLeadEmail: string
  shortageCount: number
  productionShortage: number
  onsiteShortage: number
  availablePoolCount: number
  requiredProductionCount: number
  requiredOnsiteCount: number
}

export function assignAssetReporters(
  jobIdsInOrder: ReadonlyArray<string>,
  assignments: Record<string, string[]>,
): Record<string, string> {
  const reporters: Record<string, string> = {}
  const reportCounts = new Map<string, number>()
  const orderedIds = [
    ...jobIdsInOrder.filter((id) => (assignments[id] ?? []).length <= 1),
    ...jobIdsInOrder.filter((id) => (assignments[id] ?? []).length > 1),
  ]

  for (const jobId of orderedIds) {
    const members = assignments[jobId] ?? []
    if (members.length === 0) continue
    const reporter =
      members.length === 1
        ? members[0]
        : members.reduce((best, email) => {
          const count = reportCounts.get(email.toLowerCase()) ?? 0
          const bestCount = reportCounts.get(best.toLowerCase()) ?? 0
          return count < bestCount ? email : best
        }, members[0])
    reporters[jobId] = reporter
    const key = reporter.toLowerCase()
    reportCounts.set(key, (reportCounts.get(key) ?? 0) + 1)
  }

  return reporters
}

// Loading and event duty can be separated by days with no assigned work.
export function getOnsiteBookings(
  state: OperationsStoreState,
  order: WarehouseOrderRequest,
  approvedLeaves: ReadonlyArray<ApprovedLeaveInput> = [],
  fallbackStart = "",
) {
  const start = extractManilaDateKey(order.startDateTime) || fallbackStart
  const end = extractManilaDateKey(order.endDateTime)
  const loading = extractManilaDateKey(order.scheduledWarehouseLoadingAt)
  const bookings = getCrewBookingsForRange(state, start, end >= start ? end : start, order.eventId, approvedLeaves)
  if (loading && loading < start) {
    const dispatch = getCrewBookingsForRange(state, loading, loading, order.eventId, approvedLeaves)
    for (const [email, entries] of dispatch) {
      for (const entry of entries) addBooking(bookings, email, entry)
    }
  }
  return bookings
}

export function getProductionPhaseDateRange(
  order: WarehouseOrderRequest,
  startDate: string,
  deadlineDate: string,
): { startDate: string; endDate: string } {
  const eventDay = extractManilaDateKey(order.startDateTime)
  const start = startDate || eventDay || ""
  const end = deadlineDate && deadlineDate >= start ? deadlineDate : start
  return { startDate: start, endDate: end }
}

export function getPhaseFreeCrew(input: {
  state: OperationsStoreState
  order: WarehouseOrderRequest
  rangeStart: string
  rangeEnd: string
  availableCrew: ReadonlyArray<{
    email: string
    name: string
  }>
  approvedLeaves?: ReadonlyArray<ApprovedLeaveInput>
}): Array<{
  email: string
  name: string
}> {
  const {
    state,
    order,
    rangeStart,
    rangeEnd,
    availableCrew,
    approvedLeaves = [],
  } = input
  if (!rangeStart) return [...availableCrew]
  const bookings = getCrewBookingsForRange(
    state,
    rangeStart,
    rangeEnd || rangeStart,
    order.eventId,
    approvedLeaves,
  )
  return availableCrew.filter(
    (c) => !bookings.has(normalizeCrewEmail(c.email)),
  )
}

export function getWholePeriodFreeCrew(input: {
  state: OperationsStoreState
  order: WarehouseOrderRequest
  hasCustomAssets: boolean
  startDate: string
  deadlineDate: string
  availableCrew: ReadonlyArray<{
    email: string
    name: string
  }>
  approvedLeaves?: ReadonlyArray<ApprovedLeaveInput>
}): Array<{
  email: string
  name: string
}> {
  const {
    state,
    order,
    hasCustomAssets,
    startDate,
    deadlineDate,
    availableCrew,
    approvedLeaves = [],
  } = input
  const eventDay = extractManilaDateKey(order.startDateTime)
  const eventEndDay = extractManilaDateKey(order.endDateTime) || eventDay
  const rangeStart = hasCustomAssets
    ? startDate || eventDay
    : eventDay || startDate
  const rangeEnd =
    eventEndDay && eventEndDay >= rangeStart
      ? eventEndDay
      : deadlineDate || rangeStart
  const bookings = getCrewBookingsForRange(
    state,
    rangeStart,
    rangeEnd,
    order.eventId,
    approvedLeaves,
  )
  return availableCrew.filter(
    (c) => !bookings.has(normalizeCrewEmail(c.email)),
  )
}

export function buildAutoAssignPreview(input: {
  state: OperationsStoreState
  order: WarehouseOrderRequest
  jobs: ReadonlyArray<FabricationJob>
  jobDrafts: Record<string, {
    estHours: number | undefined
    basis: EstimateBasis
    minCrew: number
  }>
  startDate: string
  deadlineDate: string
  availableCrew: ReadonlyArray<{
    email: string
    name: string
  }>
  desiredOnsiteCount?: number
  approvedLeaves?: ReadonlyArray<ApprovedLeaveInput>
}): AutoAssignPreviewResult {
  const {
    state,
    order,
    jobs,
    jobDrafts,
    startDate,
    deadlineDate,
    availableCrew,
    desiredOnsiteCount,
    approvedLeaves = [],
  } = input
  const onsiteBookings = getOnsiteBookings(state, order, approvedLeaves, startDate)
  const onsiteFreePool = availableCrew.filter(c => !onsiteBookings.has(normalizeCrewEmail(c.email)))
  const productionRange = getProductionPhaseDateRange(
    order,
    startDate,
    deadlineDate,
  )
  const productionFreePool =
    jobs.length > 0
      ? getPhaseFreeCrew({
        state,
        order,
        rangeStart: productionRange.startDate,
        rangeEnd: productionRange.endDate,
        availableCrew,
        approvedLeaves,
      })
      : []
  const prodDays = Math.max(1, inclusiveManilaDays(startDate, deadlineDate))

  let totalHours = 0
  let maxJobMinCrew = jobs.length > 0 ? 1 : 0
  const perJobNeed: Record<string, number> = {}

  for (const job of jobs) {
    const draft = jobDrafts[job.id] ?? {
      estHours:
        job.estimatedHoursPerUnitOrSet ?? job.spec.estimatedHoursPerUnitOrSet,
      basis: job.estimateBasis ?? job.spec.estimateBasis ?? "per-unit",
      minCrew: job.spec.defaultSharedShiftMinCrew ?? 1,
    }
    const clampedMin = Math.max(
      1,
      Math.min(draft.minCrew, Math.max(1, availableCrew.length)),
    )
    const calc = getJobHoursAndCrew(
      job,
      draft.estHours,
      draft.basis,
      clampedMin,
      prodDays,
    )
    totalHours += calc.totalHours
    maxJobMinCrew = Math.max(maxJobMinCrew, calc.neededCrew)
    perJobNeed[job.id] = calc.neededCrew
  }

  const requiredProductionCount =
    jobs.length === 0
      ? 0
      : Math.max(
        maxJobMinCrew,
        Math.ceil(totalHours / (DEFAULT_PRODUCTIVE_HOURS_PER_DAY * prodDays)),
      )

  const guestRange = getOnsiteGuestRange(order.pax)
  const requiredOnsiteCount = Math.max(
    1,
    Math.floor(desiredOnsiteCount ?? guestRange.minCrew),
  )

  const onsiteTeam = onsiteFreePool.slice(0, requiredOnsiteCount)
  const prodFreeSet = new Set(
    productionFreePool.map((c) => normalizeCrewEmail(c.email)),
  )
  const onsiteEligibleForProd = onsiteTeam.filter((c) =>
    prodFreeSet.has(normalizeCrewEmail(c.email)),
  )
  const onsiteEligibleSet = new Set(
    onsiteEligibleForProd.map((c) => normalizeCrewEmail(c.email)),
  )
  const productionOnlyCandidates = productionFreePool.filter(
    (c) => !onsiteEligibleSet.has(normalizeCrewEmail(c.email)),
  )
  const productionTeam = [
    ...onsiteEligibleForProd,
    ...productionOnlyCandidates,
  ].slice(0, requiredProductionCount)

  const jobParticipants: Record<string, string[]> = {}
  let cursor = 0
  for (const job of jobs) {
    const need = perJobNeed[job.id] ?? 1
    const picked: string[] = []
    if (productionTeam.length > 0) {
      const count = Math.min(need, productionTeam.length)
      for (let i = 0; i < count; i++) {
        const person = productionTeam[(cursor + i) % productionTeam.length]
        if (person && !picked.includes(person.email)) {
          picked.push(person.email)
        }
      }
      cursor = (cursor + need) % productionTeam.length
    }
    jobParticipants[job.id] = picked
  }

  const jobLeads = assignAssetReporters(
    jobs.map((j) => j.id),
    jobParticipants,
  )

  const onsiteShortage = Math.max(0, requiredOnsiteCount - onsiteFreePool.length)
  const productionShortage =
    jobs.length === 0
      ? 0
      : Math.max(0, requiredProductionCount - productionFreePool.length)
  const shortageCount = productionShortage + onsiteShortage
  const availablePoolCount = new Set([
    ...onsiteFreePool.map((c) => normalizeCrewEmail(c.email)),
    ...productionFreePool.map((c) => normalizeCrewEmail(c.email)),
  ]).size

  return {
    jobParticipants,
    jobLeads,
    onsiteEmails: onsiteTeam.map((c) => c.email),
    onsiteLeadEmail: onsiteTeam[0]?.email ?? "",
    shortageCount,
    productionShortage,
    onsiteShortage,
    availablePoolCount,
    requiredProductionCount,
    requiredOnsiteCount,
  }
}

export type ScheduleCellState = "present" | "partial" | "absent" | "no-report" | "assigned" | "leave" | "off"

export type ApprovedLeaveSummary = {
  id?: string
  crewAccountId?: string
  crewEmail: string
  startDate: string
  endDate: string
  reason?: string
}

export type DayTaskSummary = {
  eventId: string
  eventTitle: string
  taskLabel: string
  kind: "production" | "onsite"
  jobId?: string
  shift?: ShiftScheduleWindow
}

export type DayScheduleCellData = {
  state: ScheduleCellState
  tasks: DayTaskSummary[]
  logs: WorkerContributionLog[]
  approvedLeave?: ApprovedLeaveSummary
}

export type ScheduleDayColumnMeta = {
  dateKey: string
  weekdayLabel: string
  dayNumber: number
  shortDateLabel: string
  isToday: boolean
  isWeekend: boolean
}

const OFF_CELL: DayScheduleCellData = {
  state: "off",
  tasks: [],
  logs: [],
}

function enumerateDateKeysBounded(
  startDate: string,
  endDate: string,
  maxDays = 90,
): string[] | null {
  if (!startDate || !endDate || startDate > endDate) return []
  const count = inclusiveManilaDays(startDate, endDate)
  if (count <= 0) return []
  if (count > maxDays) return null
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    out.push(shiftManilaDateKey(startDate, i))
  }
  return out
}

export function buildScheduleDayColumns(
  visibleDays: ReadonlyArray<string>,
  todayKey: string,
  narrowWeekday: boolean,
): ScheduleDayColumnMeta[] {
  return visibleDays.map((dateKey) => {
    const d = new Date(`${dateKey}T12:00:00+08:00`)
    const dow = d.getUTCDay()
    const weekdayLabel = (
      narrowWeekday ? WEEKDAY_NARROW_FMT.format(d) : WEEKDAY_SHORT_FMT.format(d)
    ).toUpperCase()
    return {
      dateKey,
      weekdayLabel,
      dayNumber: Number(dateKey.slice(8, 10)),
      shortDateLabel: SHORT_DATE_FMT.format(d),
      isToday: dateKey === todayKey,
      isWeekend: dow === 0 || dow === 6,
    }
  })
}

export type CrewScheduleIndex = {
  tasksByKey: Map<string, DayTaskSummary[]>
  tasksByAccountIdKey: Map<string, DayTaskSummary[]>
  logsByKey: Map<string, WorkerContributionLog[]>
  logsByAccountIdKey: Map<string, WorkerContributionLog[]>
  leavesByKey: Map<string, ApprovedLeaveSummary>
  leavesByAccountIdKey: Map<string, ApprovedLeaveSummary>
  longSpanRosters: {
    crewAccountId?: number
    crewEmail: string
    evStart: string
    evEnd: string
    task: DayTaskSummary
    onsiteShiftKeys: Set<string>
  }[]
  longSpanProductionWindows: {
    crewAccountId?: number
    crewEmail: string
    startDate: string
    deadlineDate: string
    jobId: string
    task: DayTaskSummary
    jobShiftKeys: Set<string>
  }[]
  longSpanLeaves: ApprovedLeaveSummary[]
}

function getShiftCoveredDates(shift: ShiftScheduleWindow): string[] {
  if (shift.dailyProductiveHoursByManilaDate) {
    const keys = Object.keys(shift.dailyProductiveHoursByManilaDate).filter(
      (k) => shift.dailyProductiveHoursByManilaDate[k] > 0,
    )
    if (keys.length > 0) return keys
    return []
  }
  const s = extractManilaDateKey(shift.startDateTime)
  const e = extractManilaDateKey(shift.endDateTime) || s
  return enumerateDateKeysBounded(s, e, 90) ?? (s ? [s] : [])
}

export function buildCrewScheduleIndex(
  state: OperationsStoreState,
  approvedLeaves: ReadonlyArray<ApprovedLeaveSummary> = [],
): CrewScheduleIndex {
  const lookup = currentAccountLookup()
  const tasksByKey = new Map<string, DayTaskSummary[]>()
  const tasksByAccountIdKey = new Map<string, DayTaskSummary[]>()
  const logsByKey = new Map<string, WorkerContributionLog[]>()
  const logsByAccountIdKey = new Map<string, WorkerContributionLog[]>()
  const leavesByKey = new Map<string, ApprovedLeaveSummary>()
  const leavesByAccountIdKey = new Map<string, ApprovedLeaveSummary>()
  const onsiteShiftKeys = new Set<string>()
  const jobShiftKeys = new Set<string>()
  const longSpanRosters: CrewScheduleIndex["longSpanRosters"] = []
  const longSpanProductionWindows: CrewScheduleIndex["longSpanProductionWindows"] = []
  const longSpanLeaves: ApprovedLeaveSummary[] = []

  const pushTask = (
    crew: { accountId: number | null; email: string },
    dateKey: string,
    task: DayTaskSummary,
  ) => {
    if (crew.accountId !== null) {
      const idKey = `${crew.accountId}::${dateKey}`
      const arr = tasksByAccountIdKey.get(idKey)
      if (arr) arr.push(task)
      else tasksByAccountIdKey.set(idKey, [task])
    }
    if (crew.email) {
      const key = `${crew.email}::${dateKey}`
      const arr = tasksByKey.get(key)
      if (arr) arr.push(task)
      else tasksByKey.set(key, [task])
    }
  }

  const pushLog = (
    crew: { accountId: number | null; email: string },
    dateKey: string,
    log: WorkerContributionLog,
  ) => {
    if (crew.accountId !== null) {
      const idKey = `${crew.accountId}::${dateKey}`
      const arr = logsByAccountIdKey.get(idKey)
      if (arr) arr.push(log)
      else logsByAccountIdKey.set(idKey, [log])
    }
    if (crew.email) {
      const key = `${crew.email}::${dateKey}`
      const arr = logsByKey.get(key)
      if (arr) arr.push(log)
      else logsByKey.set(key, [log])
    }
  }

  const orderMap = new Map(state.orderRequests.map((o) => [o.eventId, o]))

  for (const order of state.orderRequests) {
    for (const shift of order.eventSchedules ?? []) {
      if (shift.status !== "scheduled") continue
      const crew = resolveAuthoritativeCrewKey(
        { accountId: shift.crewAccountId, email: shift.crewEmail },
        lookup,
      )
      if (!crew.email && crew.accountId === null) continue
      const workerKey = crew.accountId !== null ? `id:${crew.accountId}` : crew.email
      const days = getShiftCoveredDates(shift)
      for (const dk of days) {
        onsiteShiftKeys.add(`${workerKey}::${dk}::${order.eventId}`)
        pushTask(crew, dk, {
          eventId: order.eventId,
          eventTitle: order.eventTitle,
          taskLabel: `Onsite · ${shift.activityType}`,
          kind: "onsite",
          shift,
        })
      }
    }

    const activeRoster = (order.eventRoster ?? []).filter(
      (r) => !r.removedAt && isOnsiteWorker(order, { accountId: r.crewAccountId, email: r.crewEmail }),
    )
    const evStart = extractManilaDateKey(order.startDateTime)
    const evEnd = extractManilaDateKey(order.endDateTime) || evStart
    if (activeRoster.length > 0 && evStart) {
      const rosterDays = enumerateDateKeysBounded(evStart, evEnd, 90)
      for (const member of activeRoster) {
        const crew = resolveAuthoritativeCrewKey(
          { accountId: member.crewAccountId, email: member.crewEmail },
          lookup,
        )
        if (!crew.email && crew.accountId === null) continue
        const workerKey = crew.accountId !== null ? `id:${crew.accountId}` : crew.email
        const isLead = matchesAccountRef(
          { accountId: order.teamLeadAccountId, email: order.teamLeadEmail },
          { accountId: member.crewAccountId, email: member.crewEmail },
          lookup,
        )
        const task: DayTaskSummary = {
          eventId: order.eventId,
          eventTitle: order.eventTitle,
          taskLabel: isLead ? "Onsite Team Lead" : "Onsite Crew Roster",
          kind: "onsite",
        }
        if (rosterDays) {
          for (const dk of rosterDays) {
            if (!onsiteShiftKeys.has(`${workerKey}::${dk}::${order.eventId}`)) {
              pushTask(crew, dk, task)
            }
          }
        } else {
          longSpanRosters.push({
            ...(crew.accountId !== null ? { crewAccountId: crew.accountId } : {}),
            crewEmail: crew.email,
            evStart,
            evEnd,
            task,
            onsiteShiftKeys,
          })
        }
      }
    }

    for (const log of order.eventContributions ?? []) {
      const crew = resolveAuthoritativeCrewKey(
        { accountId: log.crewAccountId, email: log.crewEmail },
        lookup,
      )
      if ((crew.email || crew.accountId !== null) && log.manilaDate) {
        pushLog(crew, log.manilaDate, log)
      }
    }
  }

  for (const job of state.fabricationJobs) {
    const order = orderMap.get(job.eventId)
    const eventTitle = order?.eventTitle ?? job.eventTitle

    for (const shift of job.schedules ?? []) {
      if (shift.status !== "scheduled") continue
      const crew = resolveAuthoritativeCrewKey(
        { accountId: shift.crewAccountId, email: shift.crewEmail },
        lookup,
      )
      if (!crew.email && crew.accountId === null) continue
      const workerKey = crew.accountId !== null ? `id:${crew.accountId}` : crew.email
      const days = getShiftCoveredDates(shift)
      for (const dk of days) {
        jobShiftKeys.add(`${workerKey}::${dk}::${job.id}`)
        pushTask(crew, dk, {
          eventId: job.eventId,
          eventTitle,
          taskLabel: `Production · ${job.spec.name}`,
          kind: "production",
          jobId: job.id,
          shift,
        })
      }
    }

    if (
      job.productionWindow?.confirmed &&
      job.productionWindow.startDate &&
      job.productionWindow.deadlineDate
    ) {
      const assignedCrews = new Map<string, { accountId: number | null; email: string }>()
      const addAssigned = (crew: { accountId: number | null; email: string }) => {
        if (!crew.email && crew.accountId === null) return
        const k = crew.accountId !== null ? `id:${crew.accountId}` : crew.email
        if (!assignedCrews.has(k)) assignedCrews.set(k, crew)
      }
      if (job.participantAccountIds && job.participantAccountIds.length > 0) {
        for (const id of job.participantAccountIds) addAssigned(resolveAuthoritativeCrewKey({ accountId: id }, lookup))
      } else {
        for (const email of job.participantEmails ?? []) addAssigned(resolveAuthoritativeCrewKey({ email }, lookup))
      }
      if (job.assignedCrewAccountIds && job.assignedCrewAccountIds.length > 0) {
        for (const id of job.assignedCrewAccountIds) addAssigned(resolveAuthoritativeCrewKey({ accountId: id }, lookup))
      } else {
        for (const email of job.assignedCrewEmails ?? []) addAssigned(resolveAuthoritativeCrewKey({ email }, lookup))
      }
      if (job.productionLeadAccountId || job.productionLeadEmail) {
        addAssigned(
          resolveAuthoritativeCrewKey(
            { accountId: job.productionLeadAccountId, email: job.productionLeadEmail },
            lookup,
          ),
        )
      }
      const windowDays = enumerateDateKeysBounded(
        job.productionWindow.startDate,
        job.productionWindow.deadlineDate,
        90,
      )
      const fallbackTask: DayTaskSummary = {
        eventId: job.eventId,
        eventTitle,
        taskLabel: `Production · ${job.spec.name}`,
        kind: "production",
        jobId: job.id,
      }
      for (const [workerKey, crew] of assignedCrews.entries()) {
        if (windowDays) {
          for (const dk of windowDays) {
            if (!jobShiftKeys.has(`${workerKey}::${dk}::${job.id}`)) {
              pushTask(crew, dk, fallbackTask)
            }
          }
        } else {
          longSpanProductionWindows.push({
            ...(crew.accountId !== null ? { crewAccountId: crew.accountId } : {}),
            crewEmail: crew.email,
            startDate: job.productionWindow.startDate,
            deadlineDate: job.productionWindow.deadlineDate,
            jobId: job.id,
            task: fallbackTask,
            jobShiftKeys,
          })
        }
      }
    }

    for (const log of job.contributions ?? []) {
      const crew = resolveAuthoritativeCrewKey(
        { accountId: log.crewAccountId, email: log.crewEmail },
        lookup,
      )
      if ((crew.email || crew.accountId !== null) && log.manilaDate) {
        pushLog(crew, log.manilaDate, log)
      }
    }
  }

  for (const leave of approvedLeaves) {
    if (!leave) continue
    const email = normalizeCrewEmail(leave.crewEmail)
    const accountId =
      String(leave.crewAccountId ?? "").trim() || undefined
    const startDate =
      typeof leave.startDate === "string" ? leave.startDate.trim() : ""
    const endDate =
      typeof leave.endDate === "string" ? leave.endDate.trim() : ""
    if ((!email && !accountId) || !startDate || !endDate || startDate > endDate) continue
    const normalizedLeave: ApprovedLeaveSummary = {
      ...leave,
      ...(accountId ? { crewAccountId: accountId } : {}),
      crewEmail: email,
      startDate,
      endDate,
    }
    const leaveDays = enumerateDateKeysBounded(startDate, endDate, 60)
    if (leaveDays) {
      for (const dk of leaveDays) {
        if (email) {
          const key = `${email}::${dk}`
          if (!leavesByKey.has(key)) {
            leavesByKey.set(key, normalizedLeave)
          }
        }
        if (accountId) {
          const idKey = `${accountId}::${dk}`
          if (!leavesByAccountIdKey.has(idKey)) {
            leavesByAccountIdKey.set(idKey, normalizedLeave)
          }
        }
      }
    } else {
      longSpanLeaves.push(normalizedLeave)
    }
  }

  return {
    tasksByKey,
    tasksByAccountIdKey,
    logsByKey,
    logsByAccountIdKey,
    leavesByKey,
    leavesByAccountIdKey,
    longSpanRosters,
    longSpanProductionWindows,
    longSpanLeaves,
  }
}

export function getIndexedScheduleCellData(
  index: CrewScheduleIndex,
  crewEmail: string,
  dateKey: string,
  todayKey: string,
  crewAccountId?: string,
): DayScheduleCellData {
  const email = crewEmail.trim().toLowerCase()
  const key = `${email}::${dateKey}`
  const trimmedAccountId = crewAccountId?.trim() || ""
  const numericAccountId = trimmedAccountId ? Number(trimmedAccountId) : null
  let tasks =
    (trimmedAccountId
      ? index.tasksByAccountIdKey.get(`${trimmedAccountId}::${dateKey}`)
      : undefined) ?? (!trimmedAccountId ? index.tasksByKey.get(key) : undefined)
  const logs =
    (trimmedAccountId
      ? index.logsByAccountIdKey.get(`${trimmedAccountId}::${dateKey}`)
      : undefined) ?? (!trimmedAccountId ? index.logsByKey.get(key) : undefined)
  let approvedLeave =
    (trimmedAccountId
      ? index.leavesByAccountIdKey.get(`${trimmedAccountId}::${dateKey}`)
      : undefined) ?? (!trimmedAccountId ? index.leavesByKey.get(key) : undefined)

  if (
    index.longSpanRosters.length > 0 ||
    index.longSpanProductionWindows.length > 0
  ) {
    const extraTasks: DayTaskSummary[] = []
    for (const r of index.longSpanRosters) {
      const matchesWorker =
        numericAccountId !== null && Number.isFinite(numericAccountId)
          ? r.crewAccountId === numericAccountId
          : r.crewEmail === email
      const workerKey = r.crewAccountId !== undefined ? `id:${r.crewAccountId}` : r.crewEmail
      if (
        matchesWorker &&
        dateKey >= r.evStart &&
        dateKey <= r.evEnd &&
        !r.onsiteShiftKeys.has(`${workerKey}::${dateKey}::${r.task.eventId}`)
      ) {
        extraTasks.push(r.task)
      }
    }
    for (const w of index.longSpanProductionWindows) {
      const matchesWorker =
        numericAccountId !== null && Number.isFinite(numericAccountId)
          ? w.crewAccountId === numericAccountId
          : w.crewEmail === email
      const workerKey = w.crewAccountId !== undefined ? `id:${w.crewAccountId}` : w.crewEmail
      if (
        matchesWorker &&
        dateKey >= w.startDate &&
        dateKey <= w.deadlineDate &&
        !w.jobShiftKeys.has(`${workerKey}::${dateKey}::${w.jobId}`)
      ) {
        extraTasks.push(w.task)
      }
    }
    if (extraTasks.length > 0) {
      tasks = tasks ? [...tasks, ...extraTasks] : extraTasks
    }
  }

  if (!approvedLeave && index.longSpanLeaves.length > 0) {
    approvedLeave = index.longSpanLeaves.find((l) => {
      const matchesWorker =
        trimmedAccountId
          ? String(l.crewAccountId ?? "").trim() === trimmedAccountId
          : l.crewEmail === email
      return matchesWorker && dateKey >= l.startDate && dateKey <= l.endDate
    })
  }

  const finalTasks = tasks ?? OFF_CELL.tasks
  const finalLogs = logs ?? OFF_CELL.logs

  if (finalLogs.length === 0 && finalTasks.length === 0 && !approvedLeave) {
    return OFF_CELL
  }

  let cellState: ScheduleCellState = "off"
  if (finalLogs.length > 0) {
    if (finalLogs.some((l) => l.attendance === "Present")) cellState = "present"
    else if (finalLogs.some((l) => l.attendance === "Partial")) cellState = "partial"
    else cellState = "absent"
  } else if (approvedLeave) {
    cellState = "leave"
  } else if (finalTasks.length > 0) {
    cellState = dateKey <= todayKey ? "no-report" : "assigned"
  }

  return {
    state: cellState,
    tasks: finalTasks,
    logs: finalLogs,
    ...(approvedLeave ? { approvedLeave } : {}),
  }
}

function shiftCoversDate(shift: ShiftScheduleWindow, dateKey: string): boolean {
  if (shift.status !== "scheduled") return false
  if (shift.dailyProductiveHoursByManilaDate?.[dateKey] !== undefined) {
    return shift.dailyProductiveHoursByManilaDate[dateKey] > 0
  }
  const s = extractManilaDateKey(shift.startDateTime)
  const e = extractManilaDateKey(shift.endDateTime) || s
  return Boolean(s && e && dateKey >= s && dateKey <= e)
}

export function getScheduleCellData(
  state: OperationsStoreState,
  crewEmail: string,
  dateKey: string,
  todayKey: string,
  approvedLeaves: ReadonlyArray<ApprovedLeaveSummary> = [],
): DayScheduleCellData {
  const email = normalizeCrewEmail(crewEmail)
  const tasks: DayTaskSummary[] = []
  const logs: WorkerContributionLog[] = []
  const orderMap = new Map(state.orderRequests.map((o) => [o.eventId, o]))
  const approvedLeave = approvedLeaves.find(
    (l) =>
      Boolean(l) &&
      normalizeCrewEmail(l.crewEmail) === email &&
      typeof l.startDate === "string" &&
      typeof l.endDate === "string" &&
      Boolean(l.startDate) &&
      dateKey >= l.startDate &&
      dateKey <= l.endDate,
  )

  for (const order of state.orderRequests) {
    for (const shift of order.eventSchedules ?? []) {
      if (
        normalizeCrewEmail(shift.crewEmail) === email &&
        shiftCoversDate(shift, dateKey)
      ) {
        tasks.push({
          eventId: order.eventId,
          eventTitle: order.eventTitle,
          taskLabel: `Onsite · ${shift.activityType}`,
          kind: "onsite",
          shift,
        })
      }
    }

    const activeRoster = (order.eventRoster ?? []).filter((r) => !r.removedAt && isOnsiteWorker(order, r.crewEmail))
    const onRoster = activeRoster.some(
      (r) => normalizeCrewEmail(r.crewEmail) === email,
    )
    const evStart = extractManilaDateKey(order.startDateTime)
    const evEnd = extractManilaDateKey(order.endDateTime) || evStart
    if (
      onRoster &&
      evStart &&
      dateKey >= evStart &&
      dateKey <= evEnd &&
      !tasks.some((t) => t.eventId === order.eventId && t.kind === "onsite")
    ) {
      tasks.push({
        eventId: order.eventId,
        eventTitle: order.eventTitle,
        taskLabel:
          normalizeCrewEmail(order.teamLeadEmail) === email
            ? "Onsite Team Lead"
            : "Onsite Crew Roster",
        kind: "onsite",
      })
    }

    for (const log of order.eventContributions ?? []) {
      if (
        normalizeCrewEmail(log.crewEmail) === email &&
        log.manilaDate === dateKey
      ) {
        logs.push(log)
      }
    }
  }

  for (const job of state.fabricationJobs) {
    const order = orderMap.get(job.eventId)
    const eventTitle = order?.eventTitle ?? job.eventTitle
    let hasShift = false

    for (const shift of job.schedules ?? []) {
      if (
        normalizeCrewEmail(shift.crewEmail) === email &&
        shiftCoversDate(shift, dateKey)
      ) {
        hasShift = true
        tasks.push({
          eventId: job.eventId,
          eventTitle,
          taskLabel: `Production · ${job.spec.name}`,
          kind: "production",
          jobId: job.id,
          shift,
        })
      }
    }

    if (
      !hasShift &&
      job.productionWindow?.confirmed &&
      dateKey >= job.productionWindow.startDate &&
      dateKey <= job.productionWindow.deadlineDate
    ) {
      const assigned = new Set([
        ...(job.participantEmails ?? []).map(normalizeCrewEmail),
        ...(job.assignedCrewEmails ?? []).map(normalizeCrewEmail),
        ...(job.productionLeadEmail
          ? [normalizeCrewEmail(job.productionLeadEmail)]
          : []),
      ])
      if (assigned.has(email)) {
        tasks.push({
          eventId: job.eventId,
          eventTitle,
          taskLabel: `Production · ${job.spec.name}`,
          kind: "production",
          jobId: job.id,
        })
      }
    }

    for (const log of job.contributions ?? []) {
      if (
        normalizeCrewEmail(log.crewEmail) === email &&
        log.manilaDate === dateKey
      ) {
        logs.push(log)
      }
    }
  }

  let cellState: ScheduleCellState = "off"
  if (logs.length > 0) {
    if (logs.some((l) => l.attendance === "Present")) cellState = "present"
    else if (logs.some((l) => l.attendance === "Partial")) cellState = "partial"
    else cellState = "absent"
  } else if (approvedLeave) {
    cellState = "leave"
  } else if (tasks.length > 0) {
    cellState = dateKey <= todayKey ? "no-report" : "assigned"
  }

  return {
    state: cellState,
    tasks,
    logs,
    ...(approvedLeave ? { approvedLeave } : {}),
  }
}
