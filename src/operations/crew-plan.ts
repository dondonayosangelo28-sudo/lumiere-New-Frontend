import type {
  FabricationJob,
  OperationsStoreState,
  WarehouseOrderRequest,
  ShiftScheduleWindow,
} from "./types"

export function isCrewPlanConfirmedForEmail(
  state: OperationsStoreState,
  order: WarehouseOrderRequest,
  workerEmail: string,
): boolean {
  const email = workerEmail.trim().toLowerCase()
  if (!email) return false
  const eventJobs: FabricationJob[] = state.fabricationJobs.filter(
    (j) => j.eventId === order.eventId,
  )
  const planConfirmed =
    eventJobs.length > 0
      ? eventJobs.every((j) => Boolean(j.productionWindow?.confirmed))
      : (order.eventRoster ?? []).some((r) => !r.removedAt) &&
        (Boolean(order.teamLeadEmail) ||
          (order.eventSchedules ?? []).some((s) => s.status === "scheduled"))
  if (!planConfirmed) return false

  const inJob = eventJobs.some(
    (j) =>
      (j.assignments ?? []).some(
        (a) => a.crewEmail.trim().toLowerCase() === email,
      ) ||
      (j.participantEmails ?? []).some(
        (e) => e.trim().toLowerCase() === email,
      ) ||
      (j.assignedCrewEmails ?? []).some(
        (e) => e.trim().toLowerCase() === email,
      ) ||
      (j.schedules ?? []).some(
        (s) =>
          s.status === "scheduled" &&
          s.crewEmail.trim().toLowerCase() === email,
      ) ||
      (j.productionLeadEmail ?? j.inheritedLeadEmail ?? "")
        .trim()
        .toLowerCase() === email,
  )
  return inJob || isOnsiteWorker(order, email)
}

export function shiftDays(shift: ShiftScheduleWindow) {
  if (shift.status !== "scheduled") return []
  const dates = Object.keys(shift.dailyProductiveHoursByManilaDate ?? {})
  return dates.length ? dates : [shift.startDateTime.slice(0, 10)]
}
export function isOnsiteWorker(order: WarehouseOrderRequest, email: string) {
  const matches = (e?: string) =>
    !!email && e?.trim().toLowerCase() === email.trim().toLowerCase()
  const member = order.eventRoster?.find((r) => matches(r.crewEmail))
  if (member?.removedAt) return false
  if (member?.onsite !== undefined)
    return member.onsite || matches(order.teamLeadEmail)
  // Older onsite-only plans stored only the combined roster and lead.
  if (
    member &&
    order.teamLeadEmail &&
    !order.customSpecs.length &&
    !order.eventAssignments?.length &&
    !order.eventSchedules?.length
  )
    return true
  return !!(
    matches(order.teamLeadEmail) ||
    order.eventAssignments?.some((a) => matches(a.crewEmail)) ||
    order.crewAssignments.some((a) => matches(a.crewEmail)) ||
    order.eventSchedules?.some(
      (a) => a.status === "scheduled" && matches(a.crewEmail),
    )
  )
}

// Explicit shifts take priority. Plans made in Crew & Scheduling can have
// confirmed dates without individual timed shifts.
export function crewWorkDays(
  order: WarehouseOrderRequest,
  email: string,
  job?: FabricationJob,
) {
  const matches = (e?: string) =>
    e?.trim().toLowerCase() === email.trim().toLowerCase()
  if (!job && !isOnsiteWorker(order, email)) return []
  const shifts = ((job ? job.schedules : order.eventSchedules) ?? []).filter(
    (s) => matches(s.crewEmail),
  )
  if (shifts.length) return shifts.flatMap(shiftDays)
  if (
    job &&
    (!job.productionWindow?.confirmed ||
      ![
        ...(job.participantEmails ?? []),
        ...job.assignedCrewEmails,
        job.productionLeadEmail,
      ].some(matches))
  )
    return []
  const start = job
    ? job.productionWindow!.startDate
    : order.startDateTime.slice(0, 10)
  const end = job
    ? job.productionWindow!.deadlineDate
    : order.endDateTime.slice(0, 10)
  const days: string[] = []
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86400000)
    days.push(new Date(t).toISOString().slice(0, 10))
  return days
}
