import type { AccountIdentityRef } from "../auth/identity"
import {
  matchesAccountListRef,
  matchesAccountRef,
  toActorIdentityRef,
} from "./identity-helpers"
import type {
  FabricationJob,
  OperationsStoreState,
  WarehouseOrderRequest,
  ShiftScheduleWindow,
} from "./types"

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
  const dates = Object.keys(shift.dailyProductiveHoursByManilaDate ?? {})
  return dates.length ? dates : [shift.startDateTime.slice(0, 10)]
}
export function isOnsiteWorker(
  order: WarehouseOrderRequest,
  emailOrRef: string | AccountIdentityRef,
) {
  const actorRef = toActorIdentityRef(emailOrRef)
  if (!actorRef.accountId && !actorRef.email?.trim()) return false
  const member = order.eventRoster?.find((r) =>
    matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, actorRef),
  )
  if (member?.removedAt) return false
  const matchesLead = matchesAccountRef(
    { accountId: order.teamLeadAccountId, email: order.teamLeadEmail },
    actorRef,
  )
  if (member?.onsite !== undefined) return member.onsite || matchesLead
  // Older onsite-only plans stored only the combined roster and lead.
  if (
    member &&
    (order.teamLeadAccountId || order.teamLeadEmail) &&
    !order.customSpecs.length &&
    !order.eventAssignments?.length &&
    !order.eventSchedules?.length
  )
    return true
  return !!(
    matchesLead ||
    order.eventAssignments?.some((a) =>
      matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef),
    ) ||
    order.crewAssignments.some((a) =>
      matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef),
    ) ||
    order.eventSchedules?.some(
      (a) =>
        a.status === "scheduled" &&
        matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef),
    )
  )
}

// Explicit shifts take priority. Plans made in Crew & Scheduling can have
// confirmed dates without individual timed shifts.
export function crewWorkDays(
  order: WarehouseOrderRequest,
  emailOrRef: string | AccountIdentityRef,
  job?: FabricationJob,
) {
  const actorRef = toActorIdentityRef(emailOrRef)
  if (!job && !isOnsiteWorker(order, actorRef)) return []
  const shifts = ((job ? job.schedules : order.eventSchedules) ?? []).filter(
    (s) => matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, actorRef),
  )
  if (shifts.length) return shifts.flatMap(shiftDays)
  if (
    job &&
    (!job.productionWindow?.confirmed ||
      (!matchesAccountListRef(
        {
          accountIds: job.participantAccountIds,
          emails: job.participantEmails,
        },
        actorRef,
      ) &&
        !matchesAccountListRef(
          {
            accountIds: job.assignedCrewAccountIds,
            emails: job.assignedCrewEmails,
          },
          actorRef,
        ) &&
        !matchesAccountRef(
          {
            accountId: job.productionLeadAccountId ?? job.inheritedLeadAccountId,
            email: job.productionLeadEmail ?? job.inheritedLeadEmail,
          },
          actorRef,
        )))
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
