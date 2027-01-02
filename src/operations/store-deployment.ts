import { evaluateAttendanceEligibility } from './crew-plan'
import {
  matchesAccountListRef,
  matchesAccountRef,
  resolveOpsAccountId,
  toActorIdentityRef,
  currentAccountLookup,
} from "./identity-helpers"
import {
  normalizeAccountId,
  normalizeEmailAddress,
  resolveAccountByEmailUnambiguously,
  type AccountIdentityRef,
  type AccountLookup,
} from "../auth/identity"
import { accountName, getState as getAuthState } from "../auth/store"
import { withOperationsAndAuthLocks, type StorageLockContext } from "./storage-coordination"
import { getStorageErrorMessage } from "./storage-errors"
import { oldSystemApis, v51ContractApis } from "./apiClients"
import {
  parseManilaDateTimeMs,
  validateAndComputeShiftSchedule,
} from "./staffing-calculator"
import type {
  AssignmentMode,
  AttendanceDecisionHistoryEntry,
  CrewTaskStatus,
  EstimateBasis,
  FabricationJob,
  LeaveLetterRecord,
  OperationsStoreState,
  ShiftActivityType,
  ShiftScheduleWindow,
  WorkerAssignmentRecord,
  WorkerContributionLog,
} from "./types"
import {
  operationPolicy,
  getAvailableGroundCrewAccounts,
  hasUnresolvedMigrationFlag,
  mutateOperationsStoreCoordinated,
  recordOperationsAuditWithRecovery,
  type OpsActor,
} from "./store-core"

export type RosterOrLeadImpactReport = {
  eventId: string
  targetCrewEmail: string
  action: "remove-roster" | "replace-lead"
  affectedJobIds: string[]
  affectedJobs: {
    id: string
    name: string
    status: string
    isLead: boolean
    isParticipant: boolean
  }[]
  futureScheduleIds: string[]
  futureSchedules: ShiftScheduleWindow[]
  activeAssignmentIds: string[]
  requiresResolution: boolean
}

/**
 * Computes the impact of removing a roster member or replacing a lead BEFORE confirmation,
 * showing affected production jobs and future schedules.
 */
function isFutureUnstartedShift(s: ShiftScheduleWindow, nowMs: number): boolean {
  if (s.status !== "scheduled") return false
  const startMs = parseManilaDateTimeMs(s.startDateTime)
  return startMs === null ? true : startMs > nowMs
}

// Selections refer to today's directory. Historical rows are matched separately by ID.
function selectedCrewAccount(lookup: AccountLookup, email: string, id?: number | string | null) {
  const account = lookup.byEmail.get(email)
  if (!account || (id != null && normalizeAccountId(id) !== account.id)) return null
  return account
}


export function previewRosterOrLeadChangeImpact(
  state: OperationsStoreState,
  input: {
    eventId: string
    targetCrewEmail: string
    targetCrewAccountId?: number | string | null
    action: "remove-roster" | "replace-lead"
    referenceNowMs?: number
  },
): RosterOrLeadImpactReport {
  const email = input.targetCrewEmail.trim().toLowerCase()
  const lookup = currentAccountLookup()
  const targetRef = toActorIdentityRef(
    { accountId: input.targetCrewAccountId, email },
    lookup,
  )
  const nowMs = input.referenceNowMs ?? Date.now()
  const order = state.orderRequests.find((o) => o.eventId === input.eventId)

  const affectedJobs: RosterOrLeadImpactReport["affectedJobs"] = []
  const futureSchedules: ShiftScheduleWindow[] = []
  const activeAssignmentIds: string[] = []

  const eventJobs = state.fabricationJobs.filter(
    (j) => j.eventId === input.eventId && j.status !== "Ready to Load",
  )

  for (const job of eventJobs) {
    const isLead =
      matchesAccountRef(
        { accountId: job.productionLeadAccountId, email: job.productionLeadEmail },
        targetRef,
        lookup,
      ) ||
      matchesAccountRef(
        { accountId: job.inheritedLeadAccountId, email: job.inheritedLeadEmail },
        targetRef,
        lookup,
      )
    const isParticipant =
      matchesAccountListRef(
        { accountIds: job.participantAccountIds, emails: job.participantEmails },
        targetRef,
        lookup,
      ) ||
      matchesAccountListRef(
        { accountIds: job.assignedCrewAccountIds, emails: job.assignedCrewEmails },
        targetRef,
        lookup,
      ) ||
      (job.assignments ?? []).some(
        (a) =>
          a.status !== "Completed" &&
          matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, targetRef, lookup),
      )

    if (
      (input.action === "remove-roster" && (isLead || isParticipant)) ||
      (input.action === "replace-lead" && isLead)
    ) {
      affectedJobs.push({
        id: job.id,
        name: job.spec.name,
        status: job.status,
        isLead,
        isParticipant,
      })
    }

    for (const s of job.schedules ?? []) {
      if (!matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, targetRef, lookup)) continue
      if (isFutureUnstartedShift(s, nowMs)) {
        futureSchedules.push(s)
      }
    }

    for (const a of job.assignments ?? []) {
      if (
        a.status === "Assigned" &&
        matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, targetRef, lookup)
      ) {
        activeAssignmentIds.push(a.id)
      }
    }
  }

  for (const s of order?.eventSchedules ?? []) {
    if (!matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, targetRef, lookup)) continue
    if (isFutureUnstartedShift(s, nowMs)) {
      futureSchedules.push(s)
    }
  }

  for (const a of order?.eventAssignments ?? []) {
    if (
      a.status === "Assigned" &&
      matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, targetRef, lookup)
    ) {
      activeAssignmentIds.push(a.id)
    }
  }

  for (const a of order?.crewAssignments ?? []) {
    if (
      !a.cancelledAt &&
      a.taskStatus !== "Completed" &&
      matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, targetRef, lookup)
    ) {
      activeAssignmentIds.push(a.id)
    }
  }

  const requiresResolution =
    affectedJobs.length > 0 ||
    futureSchedules.length > 0 ||
    (input.action === "remove-roster" && activeAssignmentIds.length > 0)

  return {
    eventId: input.eventId,
    targetCrewEmail: email,
    action: input.action,
    affectedJobIds: affectedJobs.map((j) => j.id),
    affectedJobs,
    futureScheduleIds: futureSchedules.map((s) => s.id),
    futureSchedules,
    activeAssignmentIds,
    requiresResolution,
  }
}

/**
 * Warehouse Operations Manager:
 * Adds an active Ground Crew account to the event's crew group (roster).
 * Roster membership does NOT automatically schedule production or event-day work,
 * and does NOT automatically designate the member as Event Team Lead.
 */
export async function addCrewToEventRoster(
  actor: OpsActor,
  payload: {
    eventId: string
    crewEmail: string
    crewAccountId?: number | string | null
    crewName?: string
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only the Warehouse Operations Manager can modify the event crew roster.",
    }
  }
  const cleanEmail = payload.crewEmail.trim().toLowerCase()
  const explicitAccountId = normalizeAccountId(payload.crewAccountId)
  if (!cleanEmail && explicitAccountId === null) {
    return { ok: false, error: "Select a Ground Crew account to add to the roster." }
  }

  const activeCrew = getAvailableGroundCrewAccounts()
  const matchedByEmail = cleanEmail
    ? activeCrew.find((u) => u.email.toLowerCase() === cleanEmail)
    : undefined
  const matchedById =
    explicitAccountId !== null
      ? activeCrew.find((u) => Number(u.id) === explicitAccountId)
      : undefined
  if (
    explicitAccountId !== null &&
    matchedByEmail &&
    Number(matchedByEmail.id) !== explicitAccountId
  ) {
    return {
      ok: false,
      error: "Selected Ground Crew account ID does not match the provided email address.",
    }
  }
  const matchedAccount = matchedById ?? matchedByEmail
  if (activeCrew.length > 0 && !matchedAccount && !payload.crewName?.trim()) {
    return {
      ok: false,
      error: `${cleanEmail || explicitAccountId} is not an active Ground Crew account.`,
    }
  }

  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }

    const lookup = currentAccountLookup()
    if (explicitAccountId !== null && cleanEmail) {
      const emailResolved = lookup.byEmail.get(cleanEmail)
      if (emailResolved && emailResolved.id !== explicitAccountId) {
        return {
          ok: false,
          error: "Selected Ground Crew account ID does not match the provided email address.",
        }
      }
    }

    const matchedNumericId =
      matchedAccount && Number.isFinite(Number(matchedAccount.id))
        ? Number(matchedAccount.id)
        : undefined
    const resolvedAccountId = matchedNumericId ?? (explicitAccountId ?? undefined)
    const effectiveEmail =
      cleanEmail ||
      matchedAccount?.email.trim().toLowerCase() ||
      (resolvedAccountId !== undefined
        ? lookup.byId.get(resolvedAccountId)?.email.trim().toLowerCase() ?? ""
        : "")
    const crewRef = toActorIdentityRef(
      { accountId: resolvedAccountId, email: effectiveEmail },
      lookup,
    )
    const crewNumericId =
      typeof crewRef.accountId === "number" ? crewRef.accountId : undefined

    const roster = order.eventRoster ?? []
    const existing = roster.find((r) =>
      matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, crewRef, lookup),
    )
    const now = new Date().toISOString()
    const displayName =
      matchedAccount?.name || payload.crewName?.trim() || effectiveEmail
    const actorNumericId = resolveOpsAccountId(actor, lookup)

    if (existing) {
      existing.removedAt = undefined
      existing.removedByAccountId = undefined
      existing.removedByEmail = undefined
      existing.removalReason = undefined
      if (crewNumericId !== undefined && existing.crewAccountId === undefined) {
        existing.crewAccountId = crewNumericId
      }
      if (effectiveEmail) existing.crewEmail = effectiveEmail
      existing.crewName = displayName
      existing.needsWarehouseReview = false
    } else {
      roster.push({
        ...(crewNumericId !== undefined ? { crewAccountId: crewNumericId } : {}),
        crewEmail: effectiveEmail,
        crewName: displayName,
        addedAt: now,
        ...(actorNumericId !== undefined ? { addedByAccountId: actorNumericId } : {}),
        addedByEmail: actor.email,
        addedByName: actor.name,
      })
    }
    order.eventRoster = roster
    return { ok: true }
  }, { policy: operationPolicy("deployment:manage", "warehouse", "add crew to event roster", actor) })
}

/**
 * Warehouse Operations Manager:
 * Removes a member from the Event Crew Group after checking affected production jobs
 * and future schedules. Preserves original submitters, attendance, actual hours, and reports.
 */
export async function removeCrewFromEventRoster(
  actor: OpsActor,
  payload: {
    eventId: string
    crewEmail: string
    crewAccountId?: number | string | null
    reason: string
    reassignToEmail?: string
    reassignToAccountId?: number | string | null
    reassignToName?: string
    cancelFutureShifts?: boolean
    referenceNowMs?: number
  },
): Promise<
  | { ok: true; impact: RosterOrLeadImpactReport }
  | { ok: false; error: string; impact?: RosterOrLeadImpactReport }
> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only the Warehouse Operations Manager can remove a roster member.",
    }
  }
  const cleanEmail = payload.crewEmail.trim().toLowerCase()
  if (!payload.reason.trim()) {
    return {
      ok: false,
      error: "Provide a reason for removing this member from the event roster.",
    }
  }

  const replacementEmail = payload.reassignToEmail?.trim().toLowerCase() || ""
  const nowMs = payload.referenceNowMs ?? Date.now()

  return mutateOperationsStoreCoordinated((draft) => {
    const lookup = currentAccountLookup()
    const target = selectedCrewAccount(lookup, cleanEmail, payload.crewAccountId)
    if (!target) return { ok: false, error: "Select the current roster account again." }
    const targetRef = { accountId: target.id, email: target.email }
    const replacement = selectedCrewAccount(lookup, replacementEmail, payload.reassignToAccountId)
    if (replacementEmail || payload.reassignToAccountId != null) {
      if (!replacement || replacement.role !== "Ground Crew" || replacement.deletedAt || replacement.status !== "Active") {
        return { ok: false, error: "Select a matching active Ground Crew replacement account." }
      }
      if (replacement.id === target.id) {
        return { ok: false, error: "Replacement worker cannot be the same as the removed worker." }
      }
    }
    const replacementRef = replacement ? { accountId: replacement.id, email: replacement.email } : null

    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }
    if (
      matchesAccountRef(
        { accountId: order.teamLeadAccountId, email: order.teamLeadEmail },
        targetRef,
        lookup,
      ) &&
      !replacementEmail
    ) {
      return {
        ok: false,
        error:
          "Replace the Event Team Lead before removing them from the event roster.",
      }
    }

    const impact = previewRosterOrLeadChangeImpact(draft, {
      eventId: payload.eventId,
      targetCrewEmail: cleanEmail,
      targetCrewAccountId: targetRef.accountId,
      action: "remove-roster",
      referenceNowMs: nowMs,
    })

    if (
      impact.requiresResolution &&
      !replacementEmail &&
      !payload.cancelFutureShifts
    ) {
      return {
        ok: false,
        error: `Cannot remove ${cleanEmail} without resolving ${impact.affectedJobs.length} affected job(s) and ${impact.futureSchedules.length} scheduled shift(s). Specify a replacement worker or confirm cancelling future unstarted shifts.`,
        impact,
      }
    }

    const replacementAccountId = replacement?.id
    const replacementName = getAvailableGroundCrewAccounts().find(
      u => Number(u.id) === replacementAccountId,
    )?.name || payload.reassignToName?.trim() || replacementEmail

    // Helper: identify future unstarted shifts belonging to unstarted ("Assigned") assignments
    const isTransferableShift = (
      s: ShiftScheduleWindow,
      assignments: WorkerAssignmentRecord[],
    ) => {
      if (!matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, targetRef, lookup)) {
        return false
      }
      if (!isFutureUnstartedShift(s, nowMs)) return false
      const linked = assignments.find((a) => a.id === s.assignmentId)
      return !linked || linked.status === "Assigned"
    }

    // Validate replacement schedule conflicts atomically BEFORE mutating any records
    if (replacementEmail && replacementRef) {
      const candidateShifts: ShiftScheduleWindow[] = [
        ...(order.eventSchedules ?? []).filter((s) =>
          isTransferableShift(s, order.eventAssignments ?? []),
        ),
        ...draft.fabricationJobs
          .filter((j) => j.eventId === payload.eventId && j.status !== "Ready to Load")
          .flatMap((j) =>
            (j.schedules ?? []).filter((s) =>
              isTransferableShift(s, j.assignments ?? []),
            ),
          ),
      ]

      const replacementExisting: ShiftScheduleWindow[] = [
        ...draft.orderRequests.flatMap((o) => o.eventSchedules ?? []),
        ...draft.fabricationJobs.flatMap((j) => j.schedules ?? []),
      ].filter(
        (s) =>
          s.status === "scheduled" &&
          matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, replacementRef, lookup),
      )

      const againstList = [...replacementExisting]
      for (const cand of candidateShifts) {
        const cStart = parseManilaDateTimeMs(cand.startDateTime)
        const cEnd = parseManilaDateTimeMs(cand.endDateTime)
        if (cStart === null || cEnd === null) continue
        for (const ex of againstList) {
          const eStart = parseManilaDateTimeMs(ex.startDateTime)
          const eEnd = parseManilaDateTimeMs(ex.endDateTime)
          if (eStart !== null && eEnd !== null && cStart < eEnd && eStart < cEnd) {
            return {
              ok: false,
              error: `Schedule conflict: ${replacementEmail} is already scheduled during ${ex.startDateTime}–${ex.endDateTime}.`,
              impact,
            }
          }
        }
        againstList.push(cand)
      }
    }

    const now = new Date().toISOString()

    // Shared helper to transfer/cancel unstarted assignments & future unstarted shifts while preserving past/started work
    const resolveScopeAssignmentsAndShifts = (
      assignments: WorkerAssignmentRecord[],
      schedules: ShiftScheduleWindow[],
    ) => {
      for (const s of schedules) {
        if (!isTransferableShift(s, assignments)) continue
        if (replacementEmail) {
          const oldAsg = assignments.find((a) => a.id === s.assignmentId)
          if (oldAsg && oldAsg.status === "Assigned") {
            const hasNonTransferableShift = schedules.some(
              (other) =>
                other.id !== s.id &&
                other.assignmentId === oldAsg.id &&
                !isTransferableShift(other, assignments),
            )
            if (!hasNonTransferableShift) {
              oldAsg.crewAccountId = replacementAccountId
              oldAsg.crewEmail = replacementEmail
              oldAsg.crewName = replacementName
              oldAsg.updatedAt = now
            } else {
              // Split future unstarted shift into a new Assigned assignment for replacement so historical work stays intact
              const splitId = `asg-rep-${Date.now().toString().slice(-5)}-${assignments.length + 1}`
              const splitAsg: WorkerAssignmentRecord = {
                ...oldAsg,
                id: splitId,
                crewAccountId: replacementAccountId,
                crewEmail: replacementEmail,
                crewName: replacementName,
                status: "Assigned",
                startedAt: undefined,
                submittedAt: undefined,
                completedAt: undefined,
                updatedAt: now,
              }
              assignments.push(splitAsg)
              s.assignmentId = splitId
            }
          }
          s.crewAccountId = replacementAccountId
          s.crewEmail = replacementEmail
          s.crewName = replacementName
        } else if (payload.cancelFutureShifts) {
          s.status = "cancelled"
          s.cancelledAt = now
          s.cancelledByEmail = actor.email
          s.cancellationReason = payload.reason.trim()
        }
      }

      if (replacementEmail) {
        for (const a of assignments) {
          if (
            a.status === "Assigned" &&
            matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, targetRef, lookup)
          ) {
            const hasStartedOrPastShift = schedules.some(
              (s) =>
                s.assignmentId === a.id &&
                s.status === "scheduled" &&
                !isFutureUnstartedShift(s, nowMs),
            )
            if (!hasStartedOrPastShift) {
              a.crewAccountId = replacementAccountId
              a.crewEmail = replacementEmail
              a.crewName = replacementName
              a.updatedAt = now
            }
          }
        }
      }
    }

    if (replacementEmail && replacementRef) {
      const roster = order.eventRoster ?? []
      const existingRep = roster.find((r) =>
        matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, replacementRef, lookup),
      )
      if (existingRep) {
        existingRep.removedAt = undefined
        existingRep.removedByEmail = undefined
        existingRep.removalReason = undefined
        existingRep.crewAccountId = existingRep.crewAccountId ?? replacementAccountId
        existingRep.crewEmail = replacementEmail
        existingRep.crewName = replacementName
      } else {
        roster.push({
          ...(replacementAccountId !== undefined ? { crewAccountId: replacementAccountId } : {}),
          crewEmail: replacementEmail,
          crewName: replacementName,
          addedAt: now,
          addedByEmail: actor.email,
          addedByName: actor.name,
        })
      }
      order.eventRoster = roster

      if (
        matchesAccountRef(
          { accountId: order.teamLeadAccountId, email: order.teamLeadEmail },
          targetRef,
          lookup,
        )
      ) {
        order.teamLeadHistory = order.teamLeadHistory ?? []
        order.teamLeadHistory.unshift({
          id: `tlc-${Date.now().toString().slice(-6)}`,
          previousLeadAccountId: order.teamLeadAccountId,
          previousLeadEmail: order.teamLeadEmail,
          previousLeadName: order.teamLeadName,
          newLeadAccountId: replacementAccountId,
          newLeadEmail: replacementEmail,
          newLeadName: replacementName,
          changedByEmail: actor.email,
          changedByName: actor.name,
          changedAt: now,
          reason: payload.reason.trim(),
        })
        order.teamLeadAccountId = replacementAccountId
        order.teamLeadEmail = replacementEmail
        order.teamLeadName = replacementName
      }
    }

    for (const r of order.eventRoster ?? []) {
      if (
        !r.removedAt &&
        matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, targetRef, lookup)
      ) {
        r.removedAt = now
        r.removedByEmail = actor.email
        r.removalReason = payload.reason.trim()
      }
    }

    for (const job of draft.fabricationJobs) {
      if (job.eventId !== payload.eventId || job.status === "Ready to Load") continue

      const jobAssignments = job.assignments ?? (job.assignments = [])
      const jobSchedules = job.schedules ?? (job.schedules = [])
      const hasStartedOrCompletedWork = jobAssignments.some(
        (a) =>
          matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, targetRef, lookup) &&
          (a.status === "In Progress" ||
            a.status === "Submitted" ||
            a.status === "Completed"),
      )

      if (replacementEmail && replacementRef) {
        if (
          matchesAccountRef(
            { accountId: job.productionLeadAccountId, email: job.productionLeadEmail },
            targetRef,
            lookup,
          )
        ) {
          job.productionLeadAccountId = replacementAccountId
          job.productionLeadEmail = replacementEmail
          job.productionLeadName = replacementName
        }
        if (
          matchesAccountRef(
            { accountId: job.inheritedLeadAccountId, email: job.inheritedLeadEmail },
            targetRef,
            lookup,
          )
        ) {
          job.inheritedLeadAccountId = replacementAccountId
          job.inheritedLeadEmail = replacementEmail
          job.inheritedLeadName = replacementName
        }
        if (!hasStartedOrCompletedWork) {
          const replaceCrewList = (
            ids: number[] | undefined,
            emails: string[] | undefined,
          ): { ids: number[] | undefined; emails: string[] } => {
            const listEmails = emails ?? []
            const nextEmails = listEmails.map((e, idx) => {
              const idAtIdx = ids?.[idx]
              return matchesAccountRef({ accountId: idAtIdx, email: e }, targetRef, lookup)
                ? replacementEmail
                : e
            })
            const nextIds = ids
              ? ids.map((id, idx) =>
                matchesAccountRef({ accountId: id, email: listEmails[idx] }, targetRef, lookup)
                  ? (replacementAccountId ?? id)
                  : id,
              )
              : undefined
            return { ids: nextIds, emails: nextEmails }
          }
          const nextPart = replaceCrewList(job.participantAccountIds, job.participantEmails)
          job.participantAccountIds = nextPart.ids
          job.participantEmails = nextPart.emails
          const nextAssigned = replaceCrewList(job.assignedCrewAccountIds, job.assignedCrewEmails)
          job.assignedCrewAccountIds = nextAssigned.ids
          job.assignedCrewEmails = nextAssigned.emails
        } else if (
          !matchesAccountListRef(
            { accountIds: job.participantAccountIds, emails: job.participantEmails },
            replacementRef,
            lookup,
          )
        ) {
          job.participantEmails = [
            ...(job.participantEmails ?? []),
            replacementEmail,
          ]
          if (replacementAccountId !== undefined) {
            job.participantAccountIds = [
              ...(job.participantAccountIds ?? []),
              replacementAccountId,
            ]
          }
          job.assignedCrewEmails = [
            ...(job.assignedCrewEmails ?? []),
            replacementEmail,
          ]
          if (replacementAccountId !== undefined) {
            job.assignedCrewAccountIds = [
              ...(job.assignedCrewAccountIds ?? []),
              replacementAccountId,
            ]
          }
        }
      } else if (!hasStartedOrCompletedWork) {
        const filterCrewList = (
          ids: number[] | undefined,
          emails: string[] | undefined,
        ): { ids: number[] | undefined; emails: string[] } => {
          const listEmails = emails ?? []
          const keepIndices: number[] = []
          listEmails.forEach((e, idx) => {
            if (!matchesAccountRef({ accountId: ids?.[idx], email: e }, targetRef, lookup)) {
              keepIndices.push(idx)
            }
          })
          return {
            ids: ids ? keepIndices.map((i) => ids[i]) : undefined,
            emails: keepIndices.map((i) => listEmails[i]),
          }
        }
        const nextPart = filterCrewList(job.participantAccountIds, job.participantEmails)
        job.participantAccountIds = nextPart.ids
        job.participantEmails = nextPart.emails
        const nextAssigned = filterCrewList(job.assignedCrewAccountIds, job.assignedCrewEmails)
        job.assignedCrewAccountIds = nextAssigned.ids
        job.assignedCrewEmails = nextAssigned.emails
      }

      resolveScopeAssignmentsAndShifts(jobAssignments, jobSchedules)
    }

    const evtAssignments = order.eventAssignments ?? (order.eventAssignments = [])
    const evtSchedules = order.eventSchedules ?? (order.eventSchedules = [])
    resolveScopeAssignmentsAndShifts(evtAssignments, evtSchedules)

    const actorNumericId = resolveOpsAccountId(actor, lookup)
    for (const legacyAsg of order.crewAssignments ?? []) {
      if (
        legacyAsg.cancelledAt ||
        legacyAsg.taskStatus !== "Assigned" ||
        legacyAsg.startedAt ||
        legacyAsg.completedAt ||
        !matchesAccountRef(
          { accountId: legacyAsg.crewAccountId, email: legacyAsg.crewEmail },
          targetRef,
          lookup,
        )
      ) {
        continue
      }
      if (replacementEmail) {
        legacyAsg.crewAccountId = replacementAccountId
        legacyAsg.crewEmail = replacementEmail
        legacyAsg.crewName = replacementName
        legacyAsg.updatedAt = now
      } else if (payload.cancelFutureShifts) {
        legacyAsg.cancelledAt = now
        if (actorNumericId !== undefined) {
          legacyAsg.cancelledByAccountId = actorNumericId
        }
        legacyAsg.cancelledByEmail = actor.email
        legacyAsg.cancellationReason = payload.reason.trim()
        legacyAsg.updatedAt = now
      }
    }

    return { ok: true, impact }
  }, { policy: operationPolicy("deployment:manage", "warehouse", "remove crew from event roster", actor) })
}

/**
 * Warehouse Operations Manager — Personnel Deployment & Team Lead Designation:
 * Assigns a Ground Crew account to an event WITHOUT overwriting existing worker schedules or duties,
 * and WITHOUT automatically designating the first member as Team Lead unless `makeTeamLead: true`.
 */
export async function assignCrewMemberToEvent(
  actor: OpsActor,
  payload: {
    eventId: string
    assignmentId?: string
    crewEmail: string
    crewAccountId?: number | string | null
    crewName: string
    schedule: string
    duties: string
    shiftLabel: string
    makeTeamLead?: boolean
    teamLeadReason?: string
  },
): Promise<{ ok: true; assignmentId: string } | { ok: false; error: string }> {
  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }

    const lookup = currentAccountLookup()
    const normalizedEmail = payload.crewEmail.trim().toLowerCase()
    const explicitId = normalizeAccountId(payload.crewAccountId)
    if (explicitId !== null && normalizedEmail) {
      const emailResolved = lookup.byEmail.get(normalizedEmail)
      if (emailResolved && emailResolved.id !== explicitId) {
        return {
          ok: false,
          error: "Selected Ground Crew account ID does not match the provided email address.",
        }
      }
    }
    const crewRef = toActorIdentityRef(
      { accountId: explicitId, email: normalizedEmail },
      lookup,
    )
    const crewNumericId =
      typeof crewRef.accountId === "number" ? crewRef.accountId : undefined
    const cleanName = payload.crewName.trim() || normalizedEmail
    const now = new Date().toISOString()

    // Ensure member is on the event roster
    const roster = order.eventRoster ?? []
    const rosterEntry = roster.find((r) =>
      matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, crewRef, lookup),
    )
    if (rosterEntry) {
      rosterEntry.removedAt = undefined
      rosterEntry.removedByAccountId = undefined
      rosterEntry.removedByEmail = undefined
      rosterEntry.removalReason = undefined
      if (crewNumericId !== undefined && rosterEntry.crewAccountId === undefined) {
        rosterEntry.crewAccountId = crewNumericId
      }
      if (normalizedEmail) rosterEntry.crewEmail = normalizedEmail
      if (payload.crewName.trim()) rosterEntry.crewName = cleanName
    } else {
      roster.push({
        ...(crewNumericId !== undefined ? { crewAccountId: crewNumericId } : {}),
        crewEmail: normalizedEmail,
        crewName: cleanName,
        addedAt: now,
        addedByEmail: actor.email,
        addedByName: actor.name,
      })
    }
    order.eventRoster = roster

    // Only update in place if an explicit `assignmentId` was provided;
    // otherwise append a distinct assignment so existing schedules/duties are NEVER overwritten.
    const existingById = payload.assignmentId
      ? order.crewAssignments.find((a) => a.id === payload.assignmentId)
      : undefined
    if (
      existingById &&
      !matchesAccountRef(
        { accountId: existingById.crewAccountId, email: existingById.crewEmail },
        crewRef,
        lookup,
      )
    ) {
      return {
        ok: false,
        error: "Selected assignment belongs to a different crew member.",
      }
    }

    let assignmentId: string
    if (existingById) {
      if (crewNumericId !== undefined && existingById.crewAccountId === undefined) {
        existingById.crewAccountId = crewNumericId
      }
      if (normalizedEmail) existingById.crewEmail = normalizedEmail
      if (payload.crewName.trim()) existingById.crewName = cleanName
      existingById.schedule = payload.schedule.trim() || existingById.schedule
      existingById.duties = payload.duties.trim() || existingById.duties
      existingById.shiftLabel =
        payload.shiftLabel.trim() || existingById.shiftLabel
      existingById.updatedAt = now
      assignmentId = existingById.id
    } else {
      assignmentId = `asg-${Date.now().toString().slice(-6)}-${order.crewAssignments.length + 1}`
      order.crewAssignments.push({
        id: assignmentId,
        eventId: payload.eventId,
        ...(crewNumericId !== undefined ? { crewAccountId: crewNumericId } : {}),
        crewEmail: normalizedEmail,
        crewName: cleanName,
        schedule: payload.schedule.trim() || "Event Schedule — Full Shift",
        duties:
          payload.duties.trim() ||
          "Field logistics, dispatch loading checks, venue ingress, and post-event return audit.",
        shiftLabel: payload.shiftLabel.trim() || "Shift 1 — Event Operations",
        taskStatus: "Assigned",
        updatedAt: now,
      })
    }

    // Explicit Team Lead designation ONLY when `makeTeamLead === true`
    if (payload.makeTeamLead) {
      const prevAccountId = order.teamLeadAccountId
      const prevEmail = order.teamLeadEmail
      const prevName = order.teamLeadName
      order.teamLeadExplicitlySelected = true
      if (
        !matchesAccountRef(
          { accountId: prevAccountId, email: prevEmail },
          crewRef,
          lookup,
        )
      ) {
        order.teamLeadAccountId = crewNumericId
        order.teamLeadEmail = normalizedEmail
        order.teamLeadName = cleanName
        order.teamLeadHistory.unshift({
          id: `tlh-${Date.now().toString().slice(-6)}`,
          previousLeadAccountId: prevAccountId,
          previousLeadEmail: prevEmail,
          previousLeadName: prevName,
          newLeadAccountId: crewNumericId,
          newLeadEmail: normalizedEmail,
          newLeadName: cleanName,
          changedByEmail: actor.email,
          changedByName: actor.name,
          changedAt: now,
          reason:
            payload.teamLeadReason?.trim() ||
            (prevEmail
              ? "Team Lead designation reassigned by Warehouse Operations Manager."
              : "Explicit Team Lead designation by Warehouse Operations Manager."),
        })

        // Inherit onto event production jobs that haven't overridden their Production Lead
        for (const job of draft.fabricationJobs) {
          if (job.eventId !== payload.eventId) continue
          const hadInherited =
            (!job.productionLeadEmail && !job.productionLeadAccountId) ||
            matchesAccountRef(
              { accountId: job.productionLeadAccountId, email: job.productionLeadEmail },
              { accountId: prevAccountId, email: prevEmail },
              lookup,
            )
          job.inheritedLeadAccountId = crewNumericId
          job.inheritedLeadEmail = normalizedEmail
          job.inheritedLeadName = cleanName
          if (hadInherited) {
            job.productionLeadAccountId = crewNumericId
            job.productionLeadEmail = normalizedEmail
            job.productionLeadName = cleanName
          }
        }
      } else {
        if (crewNumericId !== undefined && order.teamLeadAccountId === undefined) {
          order.teamLeadAccountId = crewNumericId
        }
        if (normalizedEmail) order.teamLeadEmail = normalizedEmail
        if (payload.crewName.trim()) order.teamLeadName = cleanName
      }
    }

    return { ok: true, assignmentId }
  }, { policy: operationPolicy("deployment:manage", "warehouse", "assign crew member to event", actor) })
}

/**
 * Warehouse Operations Manager — Explicitly Select or Replace Event Team Lead:
 * - Validates membership in the event roster (or assigned crew).
 * - Preserves original submitters, attendance, hours, reports, and past leadership records.
 * - Updates inherited Production Lead on the event's production jobs where not overridden.
 */
export async function designateEventTeamLead(
  actor: OpsActor,
  payload: {
    eventId: string
    newLeadEmail: string
    newLeadAccountId?: number | string | null
    newLeadName: string
    reason: string
    updateInheritedJobLeads?: boolean
  },
): Promise<
  | { ok: true; impact: RosterOrLeadImpactReport }
  | { ok: false; error: string }
> {
  return mutateOperationsStoreCoordinated((draft) => {
    const lookup = currentAccountLookup()
    const normalizedEmail = payload.newLeadEmail.trim().toLowerCase()
    const explicitLeadId = normalizeAccountId(payload.newLeadAccountId)
    if (explicitLeadId !== null && normalizedEmail) {
      const emailResolved = lookup.byEmail.get(normalizedEmail)
      if (emailResolved && emailResolved.id !== explicitLeadId) {
        return {
          ok: false,
          error: "Selected Team Lead account ID does not match the provided email address.",
        }
      }
    }
    const newLeadRef = toActorIdentityRef(
      { accountId: explicitLeadId, email: normalizedEmail },
      lookup,
    )
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    const prevLeadEmail = order?.teamLeadEmail ?? normalizedEmail
    const prevLeadAccountId = order?.teamLeadAccountId

    const impact = previewRosterOrLeadChangeImpact(draft, {
      eventId: payload.eventId,
      targetCrewEmail: prevLeadEmail,
      targetCrewAccountId: prevLeadAccountId,
      action: "replace-lead",
    })
    if (!order) return { ok: false, error: "Event Order Request not found." }

    const isRosterOrAssigned =
      (order.eventRoster ?? []).some(
        (r) =>
          !r.removedAt &&
          matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, newLeadRef, lookup),
      ) ||
      order.crewAssignments.some((a) =>
        !a.cancelledAt &&
        matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, newLeadRef, lookup),
      )
    if (!isRosterOrAssigned) {
      return {
        ok: false,
        error:
          "The designated Event Team Lead must be a member of the event crew roster.",
      }
    }

    const now = new Date().toISOString()
    const prevEmail = order.teamLeadEmail
    const prevName = order.teamLeadName
    const cleanName = payload.newLeadName.trim() || normalizedEmail
    const newLeadNumericId =
      typeof newLeadRef.accountId === "number" ? newLeadRef.accountId : undefined

    order.teamLeadExplicitlySelected = true

    // Resolve any AUTO_DESIGNATED_TEAM_LEAD migration flag
    for (const f of order.migrationReviewFlags ?? []) {
      if (f.code === "AUTO_DESIGNATED_TEAM_LEAD" && !f.resolvedAt) {
        f.resolvedAt = now
        f.resolvedByEmail = actor.email
        f.resolvedByName = actor.name
        f.resolutionNotes = payload.reason.trim() || "Explicitly confirmed Team Lead."
      }
    }

    if (
      !matchesAccountRef(
        { accountId: order.teamLeadAccountId, email: order.teamLeadEmail },
        newLeadRef,
        lookup,
      )
    ) {
      order.teamLeadAccountId = newLeadNumericId
      order.teamLeadEmail = normalizedEmail
      order.teamLeadName = cleanName
      order.teamLeadHistory.unshift({
        id: `tlh-${Date.now().toString().slice(-6)}`,
        previousLeadAccountId: prevLeadAccountId,
        previousLeadEmail: prevEmail,
        previousLeadName: prevName,
        newLeadAccountId: newLeadNumericId,
        newLeadEmail: normalizedEmail,
        newLeadName: cleanName,
        changedByEmail: actor.email,
        changedByName: actor.name,
        changedAt: now,
        reason:
          payload.reason.trim() ||
          "Team Lead designated by Warehouse Operations Manager.",
      })
    }

    // Update inherited lead on event's production jobs unless overridden
    const shouldUpdateJobs = payload.updateInheritedJobLeads ?? true
    for (const job of draft.fabricationJobs) {
      if (job.eventId !== payload.eventId) continue
      const wasUsingInherited =
        (!job.productionLeadEmail && !job.productionLeadAccountId) ||
        matchesAccountRef(
          { accountId: job.productionLeadAccountId, email: job.productionLeadEmail },
          { accountId: prevLeadAccountId, email: prevEmail },
          lookup,
        )
      job.inheritedLeadAccountId = newLeadNumericId
      job.inheritedLeadEmail = normalizedEmail
      job.inheritedLeadName = cleanName
      if (shouldUpdateJobs && wasUsingInherited) {
        job.productionLeadAccountId = newLeadNumericId
        job.productionLeadEmail = normalizedEmail
        job.productionLeadName = cleanName
      }
    }

    void v51ContractApis.setEventTeamLead(payload.eventId, {
      newLeadEmail: normalizedEmail,
      newLeadName: cleanName,
      changedByEmail: actor.email,
      changedByName: actor.name,
      reason: payload.reason.trim(),
    })

    return { ok: true, impact }
  }, { policy: operationPolicy("deployment:manage", "warehouse", "designate event team lead", actor) })
}

function defaultInstructionsForActivity(
  activityType: ShiftActivityType,
  job?: FabricationJob,
): string {
  if (activityType === "fabrication" && job) {
    return job.spec.buildInstructions
  }
  switch (activityType) {
    case "fabrication":
      return "Execute custom production fabrication build."
    case "lead-coordination":
      return job
        ? `Coordinate and supervise production for ${job.spec.name}.`
        : "Lead event crew coordination and checkpoint supervision."
    case "loading":
      return "Execute dispatch loading counts and vehicle manifest verification."
    case "transport":
      return "Manage asset transport between warehouse and venue."
    case "setup":
      return "Execute venue ingress and placement checks."
    case "event":
      return "Provide on-site event hours support and monitoring."
    case "dismantling":
      return "Execute post-event egress pack-out."
    case "returns":
      return "Execute warehouse arrival unloading and return condition audit."
  }
}

/**
 * Warehouse Operations Manager:
 * Schedules a concrete Asia/Manila shift window for a worker on an event or production job.
 * Validates roster membership, overnight/shared-shift break rules, and cross-job/event overlaps.
 * Distinguishes assignments by event/job, duty or phase, role, and intended work context.
 */
export async function scheduleWorkerShift(
  actor: OpsActor,
  payload: {
    eventId: string
    jobId?: string
    assignmentId?: string
    createNewAssignment?: boolean
    crewEmail: string
    crewAccountId?: number | string | null
    crewName?: string
    role?: "working-lead" | "crew"
    activityType: ShiftActivityType
    startDateTime: string
    endDateTime: string
    breakMinutes?: number
    breakStartDateTime?: string
    breakEndDateTime?: string
    isSharedShift?: boolean
    sharedShiftGroupId?: string
    requiredSimultaneousCrew?: number
    instructions?: string
    allowOverlap?: boolean
  },
): Promise<
  | {
    ok: true
    shift: ShiftScheduleWindow
    assignment: WorkerAssignmentRecord
  }
  | { ok: false; error: string }
> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only the Warehouse Operations Manager can schedule shifts.",
    }
  }

  const cleanEmail = payload.crewEmail.trim().toLowerCase()
  if (!cleanEmail) {
    return { ok: false, error: "Select a worker to schedule." }
  }

  const calc = validateAndComputeShiftSchedule({
    startDateTime: payload.startDateTime,
    endDateTime: payload.endDateTime,
    breakMinutes: payload.breakMinutes,
    breakStartDateTime: payload.breakStartDateTime,
    breakEndDateTime: payload.breakEndDateTime,
    isSharedShift: payload.isSharedShift,
    requiredSimultaneousCrew: payload.requiredSimultaneousCrew,
  })
  if (!calc.ok) {
    return { ok: false, error: calc.error }
  }

  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }

    const job = payload.jobId
      ? draft.fabricationJobs.find((j) => j.id === payload.jobId)
      : undefined
    if (payload.jobId && (!job || job.eventId !== payload.eventId)) {
      return {
        ok: false,
        error: "Production job does not belong to the specified event.",
      }
    }

    const lookup = currentAccountLookup()
    const worker = selectedCrewAccount(lookup, cleanEmail, payload.crewAccountId)
    if (!worker || worker.role !== "Ground Crew" || worker.deletedAt || worker.status !== "Active") {
      return { ok: false, error: "Select a matching active Ground Crew account to schedule." }
    }
    const workerRef = { accountId: worker.id, email: worker.email }
    const belongsToWorker = (row: { crewAccountId?: number; crewEmail: string }) =>
      matchesAccountRef({ accountId: row.crewAccountId, email: row.crewEmail }, workerRef, lookup)
    const rosterMember = order.eventRoster?.find(r => !r.removedAt && belongsToWorker(r))
    if (!rosterMember) {
      return {
        ok: false,
        error: `${cleanEmail} must be added to the Event Crew Group before scheduling shifts.`,
      }
    }

    // Check cross-job and cross-event overlaps for this worker
    if (!payload.allowOverlap) {
      const existingShifts: ShiftScheduleWindow[] = [
        ...draft.orderRequests.flatMap((o) => o.eventSchedules ?? []),
        ...draft.fabricationJobs.flatMap((j) => j.schedules ?? []),
      ].filter(
        (s) =>
          s.status === "scheduled" &&
          belongsToWorker(s),
      )

      for (const s of existingShifts) {
        const sStart = parseManilaDateTimeMs(s.startDateTime)
        const sEnd = parseManilaDateTimeMs(s.endDateTime)
        if (sStart !== null && sEnd !== null) {
          if (calc.startMs < sEnd && sStart < calc.endMs) {
            return {
              ok: false,
              error: `Schedule overlap: ${cleanEmail} is already scheduled during ${s.startDateTime}–${s.endDateTime}.`,
            }
          }
        }
      }
    }

    const now = new Date().toISOString()
    const displayName =
      payload.crewName?.trim() || rosterMember?.crewName || cleanEmail

    // Find or create WorkerAssignmentRecord strictly scoped by event/job, duty/phase, role, and work context.
    // Never reuse an incomplete assignment from a different duty or instructions for the same worker.
    const targetAssignments = job
      ? (job.assignments ?? (job.assignments = []))
      : (order.eventAssignments ?? (order.eventAssignments = []))

    const expectedKind: WorkerAssignmentRecord["kind"] = job ? "production" : "event-ops"
    const expectedPhase: WorkerAssignmentRecord["phase"] =
      !job &&
        payload.activityType !== "fabrication" &&
        payload.activityType !== "lead-coordination"
        ? payload.activityType
        : undefined
    const expectedRole: WorkerAssignmentRecord["role"] =
      payload.role ?? (payload.activityType === "lead-coordination" ? "working-lead" : "crew")
    const defaultInstructions = defaultInstructionsForActivity(payload.activityType, job)
    const trimmedInstructions = payload.instructions?.trim() || ""

    let assignment: WorkerAssignmentRecord | undefined
    if (payload.assignmentId) {
      const explicitAsg = targetAssignments.find((a) => a.id === payload.assignmentId)
      if (!explicitAsg) {
        return { ok: false, error: "Selected target assignment was not found." }
      }
      if (!belongsToWorker(explicitAsg)) {
        return { ok: false, error: "Selected assignment belongs to a different worker." }
      }
      if (explicitAsg.status === "Completed") {
        return { ok: false, error: "Cannot attach a new shift to an already Completed assignment." }
      }
      const existingAct: ShiftActivityType | undefined =
        explicitAsg.activityType ??
        explicitAsg.phase ??
        (explicitAsg.kind === "production"
          ? explicitAsg.role === "working-lead"
            ? "lead-coordination"
            : "fabrication"
          : undefined)
      if (
        (existingAct && existingAct !== payload.activityType) ||
        explicitAsg.phase !== expectedPhase
      ) {
        return {
          ok: false,
          error: `Selected assignment is for ${existingAct ?? "another duty"}, not ${payload.activityType}. Create a separate duty assignment instead.`,
        }
      }
      assignment = explicitAsg
    } else if (!payload.createNewAssignment) {
      assignment = targetAssignments.find((a) => {
        if (!belongsToWorker(a)) return false
        if (a.kind !== expectedKind || (a.jobId ?? "") !== (job?.id ?? "")) return false
        if (a.status === "Completed" || a.isCorrectionAssignment) return false
        if (a.role !== expectedRole) return false
        if (a.phase !== expectedPhase) return false
        const existingAct: ShiftActivityType | undefined =
          a.activityType ??
          a.phase ??
          (a.kind === "production"
            ? a.role === "working-lead"
              ? "lead-coordination"
              : "fabrication"
            : undefined)
        if (existingAct !== payload.activityType) return false

        // On event-ops, distinct instructions represent distinct work duties unless identical
        if (!job) {
          const targetInstr = (trimmedInstructions || defaultInstructions).toLowerCase()
          if (a.instructions.trim().toLowerCase() !== targetInstr) return false
        }
        return true
      })
    }

    if (!assignment) {
      assignment = {
        id: `wasg-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 5)}-${targetAssignments.length + 1}`,
        eventId: payload.eventId,
        kind: expectedKind,
        jobId: job?.id,
        phase: expectedPhase,
        activityType: payload.activityType,
        crewAccountId: worker.id,
        crewEmail: cleanEmail,
        crewName: displayName,
        role: expectedRole,
        instructions: trimmedInstructions || defaultInstructions,
        status: "Assigned",
        progressPercent: 0,
        updatedAt: now,
      }
      targetAssignments.push(assignment)
    }

    assignment.crewAccountId ??= worker.id
    const targetSchedules = job
      ? (job.schedules ?? (job.schedules = []))
      : (order.eventSchedules ?? (order.eventSchedules = []))

    const shift: ShiftScheduleWindow = {
      id: `shf-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 5)}-${targetSchedules.length + 1}`,
      eventId: payload.eventId,
      jobId: job?.id,
      assignmentId: assignment.id,
      crewAccountId: worker.id,
      crewEmail: cleanEmail,
      crewName: displayName,
      startDateTime: payload.startDateTime,
      endDateTime: payload.endDateTime,
      breakMinutes: calc.breakMinutes,
      ...(payload.breakStartDateTime?.trim()
        ? { breakStartDateTime: payload.breakStartDateTime.trim() }
        : {}),
      ...(payload.breakEndDateTime?.trim()
        ? { breakEndDateTime: payload.breakEndDateTime.trim() }
        : {}),
      plannedProductiveHours: calc.plannedProductiveHours,
      dailyProductiveHoursByManilaDate: calc.dailyProductiveHoursByManilaDate,
      activityType: payload.activityType,
      isSharedShift: payload.isSharedShift,
      sharedShiftGroupId: payload.sharedShiftGroupId,
      requiredSimultaneousCrew: payload.requiredSimultaneousCrew,
      status: "scheduled",
    }
    targetSchedules.push(shift)

    if (job) {
      // Rebuild both parallel lists from stable owners before appending a worker.
      const owners = (ids: number[] = [], emails: string[] = []) => {
        if (ids.length && emails.length && ids.length !== emails.length) return null
        const accounts = ids.length
          ? ids.map(id => lookup.byId.get(id))
          : emails.map(email => resolveAccountByEmailUnambiguously(email, lookup))
        if (accounts.some(account => !account)) return null
        return new Map(accounts.map(account => [account!.id, account!.email]))
      }
      const participants = owners(job.participantAccountIds, job.participantEmails)
      const assigned = owners(job.assignedCrewAccountIds, job.assignedCrewEmails)
      if (!participants || !assigned) {
        return { ok: false, error: "Review unresolved production crew accounts before scheduling." }
      }
      participants.set(worker.id, worker.email)
      for (const [id, email] of participants) assigned.set(id, email)
      job.participantAccountIds = [...participants.keys()]
      job.participantEmails = [...participants.values()]
      job.assignedCrewAccountIds = [...assigned.keys()]
      job.assignedCrewEmails = [...assigned.values()]
      if (job.status === "Unassigned") {
        job.status = "Assigned"
      }
      // Only resolve MISSING_CONFIRMED_SCHEDULE for THIS job (or this worker's assignment on this job).
      // DEMO_ACCOUNT_ASSIGNED and UNCONFIRMED_PARTICIPANTS require explicit review/confirmation.
      for (const f of job.migrationReviewFlags ?? []) {
        if (
          f.code === "MISSING_CONFIRMED_SCHEDULE" &&
          !f.resolvedAt &&
          ((f.targetType === "job" && f.targetId === job.id) ||
            (f.targetType === "assignment" && f.targetId === assignment.id))
        ) {
          f.resolvedAt = now
          f.resolvedByEmail = actor.email
          f.resolvedByName = actor.name
          f.resolutionNotes = `Confirmed structured Asia/Manila schedule (${shift.startDateTime}–${shift.endDateTime}) on job ${job.spec.name}.`
        }
      }
      job.needsWarehouseReview = hasUnresolvedMigrationFlag(job.migrationReviewFlags)
      job.updatedAt = now
    }

    // Resolve ONLY the specific affected worker's UNPARSEABLE_SCHEDULE_TEXT (or worker-targeted MISSING_CONFIRMED_SCHEDULE)
    // on the event while preserving legacyScheduleText. Never clear unrelated workers' flags across the event.
    const matchingLegacyAsgIds = new Set(
      order.crewAssignments
        .filter(a => !a.cancelledAt && belongsToWorker(a))
        .map((a) => a.id),
    )
    for (const f of order.migrationReviewFlags ?? []) {
      if (f.resolvedAt) continue
      const targetsThisWorker =
        matchingLegacyAsgIds.has(f.targetId) ||
        f.targetId === assignment.id ||
        matchesAccountRef({ email: f.targetId }, workerRef, lookup)
      if (
        (f.code === "UNPARSEABLE_SCHEDULE_TEXT" && targetsThisWorker) ||
        (f.code === "MISSING_CONFIRMED_SCHEDULE" && targetsThisWorker)
      ) {
        f.resolvedAt = now
        f.resolvedByEmail = actor.email
        f.resolvedByName = actor.name
        f.resolutionNotes =
          "Entered structured Asia/Manila shift schedule for this worker while preserving original legacy schedule text."
      }
    }
    for (const asg of order.crewAssignments) {
      if (matchingLegacyAsgIds.has(asg.id)) {
        const stillFlagged = (order.migrationReviewFlags ?? []).some(
          (f) => !f.resolvedAt && f.targetId === asg.id,
        )
        asg.needsWarehouseReview = stillFlagged
      }
    }

    return { ok: true, shift, assignment }
  }, { policy: operationPolicy("deployment:manage", "warehouse", "schedule worker shift", actor) })
}

/**
 * Cancels a scheduled shift while preserving it in history and retaining any
 * previously recorded attendance or actual hours.
 */
export async function cancelScheduledShift(
  actor: OpsActor,
  payload: {
    eventId: string
    jobId?: string
    shiftId: string
    reason: string
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only the Warehouse Operations Manager can cancel a scheduled shift.",
    }
  }
  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }

    const schedules = payload.jobId
      ? draft.fabricationJobs.find((j) => j.id === payload.jobId)?.schedules
      : order.eventSchedules
    const shift = schedules?.find((s) => s.id === payload.shiftId)
    if (!shift) return { ok: false, error: "Scheduled shift not found." }

    shift.status = "cancelled"
    shift.cancelledAt = new Date().toISOString()
    shift.cancelledByEmail = actor.email
    shift.cancellationReason =
      payload.reason.trim() || "Cancelled by Warehouse Operations Manager."

    return { ok: true }
  }, { policy: operationPolicy("deployment:manage", "warehouse", "cancel scheduled shifts", actor) })
}

/**
 * Ground Crew — Assigned Work Task Execution & Blocker Reporting:
 * Ground Crew can start tasks, report a blocker with reason, resume work, and mark tasks complete.
 */
export async function updateCrewTaskExecutionStatus(
  actor: OpsActor,
  payload: {
    eventId: string
    assignmentId: string
    status: CrewTaskStatus
    blockerReason?: string
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false, error: "Event not found." }

    const assignment = order.crewAssignments.find(
      (a) => a.id === payload.assignmentId,
    )
    if (!assignment) return { ok: false, error: "Crew assignment not found." }
    if (assignment.cancelledAt) {
      return { ok: false, error: "This task assignment has been cancelled." }
    }

    if (actor.role === "Ground Crew" && !matchesAccountRef(
      { accountId: assignment.crewAccountId, email: assignment.crewEmail }, actor,
    )) {
      return { ok: false, error: "This task is no longer assigned to you." }
    }
    if (order.warehouseClosed && actor.role !== "Warehouse Operations Manager") {
      return {
        ok: false,
        error: "Cannot change task status after Warehouse event accountability is closed.",
      }
    }
    if (
      assignment.taskStatus === "Completed" &&
      actor.role !== "Warehouse Operations Manager"
    ) {
      return {
        ok: false,
        error: "Completed task assignments cannot be reopened by Ground Crew.",
      }
    }

    if (payload.status === "Blocked" && !payload.blockerReason?.trim()) {
      return {
        ok: false,
        error: "Provide the blocker reason so Warehouse can resolve it.",
      }
    }

    const now = new Date().toISOString()
    assignment.taskStatus = payload.status
    assignment.updatedAt = now
    if (
      (payload.status === "InProgress" || payload.status === "In Progress") &&
      !assignment.startedAt
    ) {
      assignment.startedAt = now
    }
    if (payload.status === "Blocked") {
      assignment.blockerReason = payload.blockerReason?.trim()
    } else if (
      payload.status === "InProgress" ||
      payload.status === "In Progress" ||
      payload.status === "Completed"
    ) {
      assignment.blockerReason = undefined
    }
    if (payload.status === "Completed") {
      assignment.completedAt = now
    }

    void oldSystemApis.manning.updateAssignmentStatus(payload.assignmentId, {
      status: payload.status,
      blockerReason: payload.blockerReason,
    })

    return { ok: true }
  }, { policy: operationPolicy("deployment:manage", "field", "update crew task execution status", actor) })
}

export type CrewAccountRef = {
  id: string
  email: string
  name?: string
}

export type LeaveCrewResolution =
  | {
    resolved: true
    accountId: string
    crewEmail: string
    crewName?: string
    via: "accountId" | "uniqueEmail"
  }
  | {
    resolved: false
    reason: string
  }

/**
 * Resolves a LeaveLetterRecord to a single verified Ground Crew account.
 * Uses `crewAccountId` as the canonical link when present; for older email-only
 * records, resolves only when the normalized email matches exactly one account.
 * Never infers identity from display name.
 */
export function resolveLeaveCrewAccount(
  letter: Pick<Partial<LeaveLetterRecord>, "crewAccountId" | "crewEmail">,
  accounts: ReadonlyArray<CrewAccountRef> = getAvailableGroundCrewAccounts(),
): LeaveCrewResolution {
  const rawId = String(letter.crewAccountId ?? "").trim()
  if (rawId) {
    const byId = accounts.find((a) => String(a.id).trim() === rawId)
    if (byId) {
      return {
        resolved: true,
        accountId: String(byId.id),
        crewEmail: byId.email.trim().toLowerCase(),
        crewName: byId.name,
        via: "accountId",
      }
    }
    return {
      resolved: false,
      reason: `Linked crew account (${rawId}) does not match an active Ground Crew account.`,
    }
  }

  const email =
    typeof letter.crewEmail === "string"
      ? letter.crewEmail.trim().toLowerCase()
      : ""
  if (!email) {
    return {
      resolved: false,
      reason:
        "This request has no crew account ID or email address. Link a verified crew account before approving (display name is never used to match).",
    }
  }

  const matches = accounts.filter(
    (a) => a.email.trim().toLowerCase() === email,
  )
  if (matches.length === 1) {
    return {
      resolved: true,
      accountId: String(matches[0].id),
      crewEmail: matches[0].email.trim().toLowerCase(),
      crewName: matches[0].name,
      via: "uniqueEmail",
    }
  }
  if (matches.length > 1) {
    return {
      resolved: false,
      reason: `Multiple Ground Crew accounts share ${email}. Resolve the duplicate account before approving.`,
    }
  }
  return {
    resolved: false,
    reason: `No active Ground Crew account matches ${email}. Link a verified crew account before approving.`,
  }
}

export async function decideLeaveLetter(
  actor: OpsActor,
  payload: {
    leaveId: string
    decision: "Approved" | "Declined"
    startDate: string
    endDate: string
    note?: string
  },
): Promise<{ ok: true; letter: LeaveLetterRecord } | { ok: false; error: string }> {
  const startDate = payload.startDate.trim()
  const endDate = payload.endDate.trim()
  const dateRe = /^\d{4}-\d{2}-\d{2}$/
  if (!dateRe.test(startDate) || !dateRe.test(endDate)) {
    return { ok: false, error: "Both leave dates are required." }
  }
  if (endDate < startDate) {
    return { ok: false, error: "To date cannot be before From date." }
  }
  const cleanNote = payload.note?.trim() ?? ""
  if (payload.decision === "Declined" && cleanNote.length < 3) {
    return {
      ok: false,
      error: "Add a note of at least 3 characters to decline.",
    }
  }

  const activeCrew = getAvailableGroundCrewAccounts()

  return mutateOperationsStoreCoordinated((draft) => {
    draft.leaveLetters ??= []
    const letter = draft.leaveLetters.find((l) => l.id === payload.leaveId)
    if (!letter) {
      return { ok: false, error: "Leave letter not found." }
    }
    if (letter.status !== "Waiting for checking") {
      return {
        ok: false,
        error: `This leave letter was already marked ${letter.status}.`,
      }
    }

    if (payload.decision === "Approved") {
      const resolution = resolveLeaveCrewAccount(letter, activeCrew)
      if (!resolution.resolved) {
        return { ok: false, error: resolution.reason }
      }
      letter.crewAccountId = resolution.accountId
      letter.crewEmail =
        (typeof letter.crewEmail === "string" && letter.crewEmail.trim().toLowerCase()) ||
        resolution.crewEmail
    }

    const now = new Date().toISOString()
    letter.status = payload.decision
    letter.startDate = startDate
    letter.endDate = endDate
    letter.decidedAt = now
    letter.decidedByEmail = actor.email
    letter.decidedByName = actor.name
    letter.decisionNote = cleanNote || undefined

    return { ok: true, letter }
  }, { policy: operationPolicy("deployment:manage", "warehouse", "decide leave letter", actor) })
}

export type LeaveDateInterval = {
  start: string
  end: string
}

export function getEffectiveLeaveInterval(
  letter: Pick<
    LeaveLetterRecord,
    "status" | "requestedStart" | "requestedEnd" | "startDate" | "endDate"
  >,
): LeaveDateInterval | null {
  if (letter.status === "Declined") return null
  if (letter.status === "Approved") {
    const start = (letter.startDate ?? letter.requestedStart).trim()
    const end = (letter.endDate ?? letter.requestedEnd).trim()
    return start && end ? { start, end } : null
  }
  const start = letter.requestedStart.trim()
  const end = letter.requestedEnd.trim()
  return start && end ? { start, end } : null
}

export function findLeaveOverlapRanges(
  requestedStart: string,
  requestedEnd: string,
  existingIntervals: ReadonlyArray<LeaveDateInterval>,
): LeaveDateInterval[] {
  if (!requestedStart || !requestedEnd || requestedEnd < requestedStart) {
    return []
  }
  const overlaps: LeaveDateInterval[] = []
  for (const interval of existingIntervals) {
    if (!interval.start || !interval.end || interval.end < interval.start) {
      continue
    }
    if (requestedStart <= interval.end && requestedEnd >= interval.start) {
      const start =
        requestedStart > interval.start ? requestedStart : interval.start
      const end = requestedEnd < interval.end ? requestedEnd : interval.end
      overlaps.push({ start, end })
    }
  }
  return overlaps.sort((a, b) => a.start.localeCompare(b.start))
}

function formatOverlapDateLabel(
  start: string,
  end: string,
  referenceYear: number,
): string {
  const fmt = (value: string) => {
    const date = new Date(`${value}T12:00:00`)
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      ...(date.getFullYear() !== referenceYear && { year: "numeric" }),
    })
  }
  return start === end ? fmt(start) : `${fmt(start)} – ${fmt(end)}`
}

export async function submitLeaveLetter(
  actor: OpsActor,
  payload: {
    requestedStart: string
    requestedEnd: string
    message: string
    photoUrls?: string[]
  },
): Promise<{ ok: true; letter: LeaveLetterRecord } | { ok: false; error: string }> {
  const start = payload.requestedStart.trim()
  const end = payload.requestedEnd.trim()
  const message = payload.message.trim()
  const dateRe = /^\d{4}-\d{2}-\d{2}$/
  if (!dateRe.test(start) || !dateRe.test(end)) {
    return { ok: false, error: "Select both requested start and end dates." }
  }
  if (end < start) {
    return { ok: false, error: "End date cannot be before start date." }
  }
  if (!message) {
    return { ok: false, error: "Provide a brief leave reason." }
  }

  const activeCrew = getAvailableGroundCrewAccounts()
  const normalizedEmail = actor.email.trim().toLowerCase()
  const emailMatches = activeCrew.filter(
    (c) => c.email.trim().toLowerCase() === normalizedEmail,
  )
  const resolvedAccountId =
    actor.accountId !== undefined && String(actor.accountId).trim()
      ? String(actor.accountId).trim()
      : emailMatches.length === 1
        ? emailMatches[0].id
        : undefined

  return mutateOperationsStoreCoordinated((draft) => {
    draft.leaveLetters ??= []
    const existingForMember = draft.leaveLetters
      .filter((letter) =>
        resolvedAccountId && letter.crewAccountId
          ? String(letter.crewAccountId) === resolvedAccountId
          : letter.crewEmail.trim().toLowerCase() === normalizedEmail,
      )
      .map(getEffectiveLeaveInterval)
      .filter((v): v is LeaveDateInterval => Boolean(v))

    const overlaps = findLeaveOverlapRanges(start, end, existingForMember)
    if (overlaps.length > 0) {
      const refYear = Number(start.slice(0, 4))
      const labels = overlaps.map((o) =>
        formatOverlapDateLabel(o.start, o.end, refYear),
      )
      return {
        ok: false,
        error: `Selected dates overlap existing pending or approved leave (${labels.join(", ")}).`,
      }
    }

    const letter: LeaveLetterRecord = {
      id: `leave-${Date.now().toString(36)}-${draft.leaveLetters.length + 1}`,
      ...(resolvedAccountId ? { crewAccountId: resolvedAccountId } : {}),
      crewEmail: normalizedEmail,
      crewName: actor.name,
      photoUrls: payload.photoUrls,
      requestedStart: start,
      requestedEnd: end,
      message,
      status: "Waiting for checking",
      submittedAt: new Date().toISOString(),
    }
    draft.leaveLetters.unshift(letter)
    return { ok: true, letter }
  }, { policy: operationPolicy("deployment:crew", "crew", "submit leave letter", actor) })
}

export async function flagEventCrewShortage(
  actor: OpsActor,
  eventId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (actor.role !== "Warehouse Operations Manager") {
    return { ok: false, error: "Only the Warehouse Operations Manager can flag a crew shortage." }
  }
  const ownerAccountId = resolveOpsAccountId(actor) ?? null
  try {
    return await mutateOperationsStoreCoordinated((draft) => {
      const order = draft.orderRequests.find((event) => event.eventId === eventId)
      if (!order || order.warehouseClosed) {
        return { ok: false, error: "This event is unavailable or already closed." }
      }
      order.crewShortageFlaggedAt ??= new Date().toISOString()
      return { ok: true }
    }, {
      rollbackOnStorageFailure: true,
      policy: {
        action: "deployment:manage",
        allowedRoles: ["Warehouse Operations Manager"],
        expectedOwnerAccountId: ownerAccountId,
        unauthorizedMessage: "You no longer have permission to flag a crew shortage.",
      },
    })
  } catch {
    return { ok: false, error: "Could not save the crew shortage flag. Please try again." }
  }
}

export async function clearEventCrewShortageFlag(
  actor: OpsActor,
  eventId: string,
  options?: { expectedFlaggedAt?: string; discardContext?: StorageLockContext },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (actor.role !== "Warehouse Operations Manager" && actor.role !== "System Admin") {
    return { ok: false, error: "Only authorized Warehouse staff can clear a crew shortage flag." }
  }
  const ownerAccountId = resolveOpsAccountId(actor) ?? null
  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((event) => event.eventId === eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }
    if (order.crewShortageFlaggedAt) {
      if (
        options?.expectedFlaggedAt &&
        order.crewShortageFlaggedAt !== options.expectedFlaggedAt
      ) {
        return {
          ok: false,
          error: "A newer crew shortage flag was recorded. Review it before clearing.",
          superseded: true,
        }
      }
      delete order.crewShortageFlaggedAt
    }
    return { ok: true }
  }, {
    rollbackOnStorageFailure: Boolean(options?.discardContext),
    policy: {
      action: "deployment:manage",
      allowedRoles: ["Warehouse Operations Manager", "System Admin"],
      expectedOwnerAccountId: ownerAccountId,
      unauthorizedMessage: "You no longer have permission to clear a crew shortage flag.",
    },
  }, options?.discardContext)
}

/**
 * Warehouse Operations Manager:
 * Validates the entire crew & production plan before writing, then saves the
 * event roster, onsite team lead, and all production windows/assignments
 * through one atomic store mutation with storage-failure rollback.
 */
export async function confirmEventCrewPlan(
  actor: OpsActor,
  payload: {
    eventId: string
    rosterEmails: string[]
    rosterAccountIds?: (number | undefined)[]
    crewIdsByAddress?: Record<string, number>
    onsiteEmails?: string[]
    onsiteAccountIds?: (number | undefined)[]
    onsiteLeadEmail?: string
    onsiteLeadAccountId?: number | string | null
    reason?: string
    startDate: string
    deadlineDate: string
    availableProductionDays: number
    jobs: {
      jobId: string
      estimatedHoursPerUnitOrSet: number
      estimateBasis: EstimateBasis
      assignmentMode?: AssignmentMode
      participantEmails: string[]
      participantAccountIds?: (number | undefined)[]
      productionLeadEmail?: string
      productionLeadAccountId?: number | string | null
    }[]
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error:
        "Only the Warehouse Operations Manager can confirm the event crew plan.",
    }
  }

  const hasJobs = payload.jobs.length > 0
  if (hasJobs) {
    if (!payload.startDate || !payload.deadlineDate) {
      return {
        ok: false,
        error: "Select both the production start date and deadline date.",
      }
    }
    if (payload.startDate > payload.deadlineDate) {
      return {
        ok: false,
        error: "Production start date must be on or before the deadline date.",
      }
    }
    if (
      !Number.isFinite(payload.availableProductionDays) ||
      payload.availableProductionDays <= 0
    ) {
      return {
        ok: false,
        error: "Available production days must be greater than zero.",
      }
    }
  }

  const activeCrew = getAvailableGroundCrewAccounts()
  const activeCrewByEmail = new Map(
    activeCrew.map((c) => [c.email.trim().toLowerCase(), c]),
  )
  const hintIdsByEmail = new Map<string, number>()
  for (const [rawEmail, rawId] of Object.entries(payload.crewIdsByAddress ?? {})) {
    const clean = rawEmail.trim().toLowerCase()
    const numId = normalizeAccountId(rawId)
    if (clean && numId !== null) hintIdsByEmail.set(clean, numId)
  }
  const authAccounts = getAuthState().accounts

  const cleanLeadEmail = payload.onsiteLeadEmail?.trim().toLowerCase() || ""
  const explicitRosterHintByEmail = new Map<string, number>()
  payload.rosterEmails.forEach((raw, idx) => {
    const clean = raw.trim().toLowerCase()
    const numId = normalizeAccountId(payload.rosterAccountIds?.[idx])
    if (clean && numId !== null && !explicitRosterHintByEmail.has(clean)) {
      explicitRosterHintByEmail.set(clean, numId)
    }
  })
  const allToRoster = new Set<string>(
    [
      ...payload.rosterEmails.map((e) => e.trim().toLowerCase()),
      ...(cleanLeadEmail ? [cleanLeadEmail] : []),
    ].filter(Boolean),
  )

  try {
    return await mutateOperationsStoreCoordinated(
      (draft) => {
        const order = draft.orderRequests.find(
          (o) => o.eventId === payload.eventId,
        )
        if (!order) {
          return { ok: false, error: "Event Order Request not found." }
        }

        const lookup = currentAccountLookup()
        const resolvePlanRef = (
          rawEmail: string,
          explicitAccountId?: number | string | null,
        ): { ok: true; ref: AccountIdentityRef; numericId?: number; email: string } | { ok: false; error: string } => {
          const email = rawEmail.trim().toLowerCase()
          const hintId = normalizeAccountId(explicitAccountId) ?? hintIdsByEmail.get(email) ?? null
          if (hintId !== null) {
            const byIdAcc = lookup.byId.get(hintId)
            const byEmailAcc = email ? lookup.byEmail.get(email) : undefined
            if (byEmailAcc && byEmailAcc.id !== hintId) {
              return {
                ok: false,
                error: `Crew selection for ${email} is out of date. Reopen the event crew plan before confirming.`,
              }
            }
            if (!byIdAcc && lookup.byId.size > 0) {
              return {
                ok: false,
                error: `Crew selection for ${email} refers to an account that no longer exists. Reopen the event crew plan before confirming.`,
              }
            }
            if (byIdAcc && email && normalizeEmailAddress(byIdAcc.email) !== email) {
              return {
                ok: false,
                error: `Crew selection for ${email} is out of date because that account changed email. Reopen the event crew plan before confirming.`,
              }
            }
          } else if (email && lookup.byEmail.has(email)) {
            const unambiguous = resolveAccountByEmailUnambiguously(email, lookup)
            if (!unambiguous) {
              return {
                ok: false,
                error: `Crew selection for ${email} has ambiguous account ownership because that email was reassigned. Reopen and reselect the crew member before confirming.`,
              }
            }
          }
          const matchedActive = activeCrewByEmail.get(email)
          const matchedActiveId =
            matchedActive && Number.isFinite(Number(matchedActive.id))
              ? Number(matchedActive.id)
              : null
          const resolvedId = hintId ?? matchedActiveId ?? undefined
          const ref = toActorIdentityRef({ accountId: resolvedId, email }, lookup)
          const numericId = typeof ref.accountId === "number" ? ref.accountId : undefined
          return { ok: true, ref, numericId, email }
        }

        // 1. Validate every roster member up front using permanent identity
        const rosterRefByEmail = new Map<string, { ref: AccountIdentityRef; numericId?: number; email: string }>()
        for (const email of allToRoster) {
          const explicitHint =
            email === cleanLeadEmail
              ? (payload.onsiteLeadAccountId ?? explicitRosterHintByEmail.get(email))
              : explicitRosterHintByEmail.get(email)
          const resolved = resolvePlanRef(email, explicitHint)
          if (!resolved.ok) return resolved
          rosterRefByEmail.set(email, resolved)

          const matchedActive = activeCrewByEmail.get(email)
          const existingMember = (order.eventRoster ?? []).find((r) =>
            matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, resolved.ref, lookup),
          )
          if (activeCrew.length > 0 && !matchedActive && !existingMember) {
            return {
              ok: false,
              error: `${email} is not an active Ground Crew account.`,
            }
          }
          const matchedAuth =
            resolved.numericId !== undefined
              ? authAccounts.find((u) => Number(u.id) === resolved.numericId)
              : authAccounts.find((u) => u.email.trim().toLowerCase() === email)
          if (
            matchedAuth &&
            (matchedAuth.role !== "Ground Crew" ||
              Boolean(matchedAuth.deletedAt) ||
              matchedAuth.status !== "Active")
          ) {
            return {
              ok: false,
              error: `Confirmed crew must be eligible active Ground Crew accounts (${email}).`,
            }
          }
        }

        let onsiteLeadResolved: { ref: AccountIdentityRef; numericId?: number; email: string } | undefined
        if (cleanLeadEmail) {
          const leadRes = resolvePlanRef(cleanLeadEmail, payload.onsiteLeadAccountId)
          if (!leadRes.ok) return leadRes
          onsiteLeadResolved = leadRes
        }

        const onsiteResolvedList: { ref: AccountIdentityRef; numericId?: number; email: string }[] = []
        if (payload.onsiteEmails) {
          for (let idx = 0; idx < payload.onsiteEmails.length; idx++) {
            const cleanOnsite = payload.onsiteEmails[idx]?.trim().toLowerCase() || ""
            if (!cleanOnsite) continue
            const onRes = resolvePlanRef(cleanOnsite, payload.onsiteAccountIds?.[idx])
            if (!onRes.ok) return onRes
            onsiteResolvedList.push(onRes)
          }
        }

        // 2. Validate every production job up front before any mutation
        const validatedJobs: {
          job: FabricationJob
          spec: (typeof payload.jobs)[number]
          cleanParticipants: string[]
          participantRefs: { ref: AccountIdentityRef; numericId?: number; email: string }[]
          cleanJobLead: string
          jobLeadResolved?: { ref: AccountIdentityRef; numericId?: number; email: string }
        }[] = []

        for (const spec of payload.jobs) {
          const job = draft.fabricationJobs.find((j) => j.id === spec.jobId)
          if (!job || job.eventId !== payload.eventId) {
            return {
              ok: false,
              error: `Production job ${spec.jobId} not found for this event.`,
            }
          }
          if (
            !Number.isFinite(spec.estimatedHoursPerUnitOrSet) ||
            spec.estimatedHoursPerUnitOrSet <= 0
          ) {
            return {
              ok: false,
              error: `${job.spec.name}: Estimated labor hours per unit or complete set must be greater than zero.`,
            }
          }
          const seenPart = new Set<string>()
          const cleanParticipants: string[] = []
          const participantRefs: { ref: AccountIdentityRef; numericId?: number; email: string }[] = []
          for (let idx = 0; idx < spec.participantEmails.length; idx++) {
            const cleanP = spec.participantEmails[idx]?.trim().toLowerCase() || ""
            if (!cleanP || seenPart.has(cleanP)) continue
            seenPart.add(cleanP)
            const pRes = resolvePlanRef(cleanP, spec.participantAccountIds?.[idx])
            if (!pRes.ok) return pRes
            cleanParticipants.push(cleanP)
            participantRefs.push(pRes)
          }
          const rosterRefs = Array.from(rosterRefByEmail.values()).map((r) => r.ref)
          const notOnRoster = participantRefs.filter(
            (p) =>
              !rosterRefs.some((rRef) => matchesAccountRef(rRef, p.ref, lookup)),
          )
          if (notOnRoster.length > 0) {
            return {
              ok: false,
              error: `${job.spec.name}: Confirmed production participants must belong to the Event Crew Group roster (${notOnRoster.map((p) => p.email).join(", ")}).`,
            }
          }
          const cleanJobLead = spec.productionLeadEmail?.trim().toLowerCase() || ""
          let jobLeadResolved: { ref: AccountIdentityRef; numericId?: number; email: string } | undefined
          if (cleanJobLead) {
            const jlRes = resolvePlanRef(cleanJobLead, spec.productionLeadAccountId)
            if (!jlRes.ok) return jlRes
            jobLeadResolved = jlRes
            if (
              rosterRefs.length > 0 &&
              !rosterRefs.some((rRef) => matchesAccountRef(rRef, jlRes.ref, lookup))
            ) {
              return {
                ok: false,
                error: `${job.spec.name}: Selected Production Lead (${cleanJobLead}) must be an active member of the Event Crew Group roster.`,
              }
            }
          }
          validatedJobs.push({
            job,
            spec,
            cleanParticipants,
            participantRefs,
            cleanJobLead,
            jobLeadResolved,
          })
        }

        // 3. Apply all mutations atomically (idempotent on retry)
        const now = new Date().toISOString()
        const roster = order.eventRoster ?? []
        const actorNumericId = resolveOpsAccountId(actor, lookup)

        for (const [email, resolved] of rosterRefByEmail.entries()) {
          const matchedActive =
            resolved.numericId !== undefined
              ? activeCrew.find((c) => Number(c.id) === resolved.numericId)
              : activeCrewByEmail.get(email)
          const existing = roster.find((r) =>
            matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, resolved.ref, lookup),
          )
          const displayName =
            matchedActive?.name || existing?.crewName || email
          if (existing) {
            existing.removedAt = undefined
            existing.removedByAccountId = undefined
            existing.removedByEmail = undefined
            existing.removalReason = undefined
            if (resolved.numericId !== undefined && existing.crewAccountId === undefined) {
              existing.crewAccountId = resolved.numericId
            }
            existing.crewEmail = email
            existing.crewName = displayName
            existing.needsWarehouseReview = false
          } else {
            roster.push({
              ...(resolved.numericId !== undefined ? { crewAccountId: resolved.numericId } : {}),
              crewEmail: email,
              crewName: displayName,
              addedAt: now,
              ...(actorNumericId !== undefined ? { addedByAccountId: actorNumericId } : {}),
              addedByEmail: actor.email,
              addedByName: actor.name,
            })
          }
        }

        const rosterRefList = Array.from(rosterRefByEmail.values()).map((r) => r.ref)
        for (const member of roster) {
          const memberIdentity = {
            accountId: member.crewAccountId,
            email: member.crewEmail,
          }
          if (payload.onsiteEmails) {
            member.onsite =
              Boolean(
                onsiteLeadResolved &&
                matchesAccountRef(memberIdentity, onsiteLeadResolved.ref, lookup),
              ) ||
              onsiteResolvedList.some((o) =>
                matchesAccountRef(memberIdentity, o.ref, lookup),
              )
          }
          if (
            !member.removedAt &&
            !rosterRefList.some((rRef) => matchesAccountRef(memberIdentity, rRef, lookup))
          ) {
            member.removedAt = now
            if (actorNumericId !== undefined) {
              member.removedByAccountId = actorNumericId
            }
            member.removedByEmail = actor.email
            member.removalReason = "Updated confirmed crew assignment"
          }
        }
        order.eventRoster = roster

        if (cleanLeadEmail && onsiteLeadResolved) {
          const prevAccountId = order.teamLeadAccountId
          const prevEmail = order.teamLeadEmail
          const prevName = order.teamLeadName
          const leadNumericId = onsiteLeadResolved.numericId
          const matchedRosterLead = roster.find((r) =>
            matchesAccountRef({ accountId: r.crewAccountId, email: r.crewEmail }, onsiteLeadResolved.ref, lookup),
          )
          const matchedActiveLead =
            leadNumericId !== undefined
              ? activeCrew.find((c) => Number(c.id) === leadNumericId)
              : activeCrewByEmail.get(cleanLeadEmail)
          const leadName =
            matchedActiveLead?.name ||
            matchedRosterLead?.crewName ||
            cleanLeadEmail

          order.teamLeadExplicitlySelected = true
          for (const f of order.migrationReviewFlags ?? []) {
            if (f.code === "AUTO_DESIGNATED_TEAM_LEAD" && !f.resolvedAt) {
              f.resolvedAt = now
              f.resolvedByEmail = actor.email
              f.resolvedByName = actor.name
              f.resolutionNotes =
                payload.reason?.trim() || "Explicitly confirmed Team Lead."
            }
          }

          if (
            !matchesAccountRef(
              { accountId: prevAccountId, email: prevEmail },
              onsiteLeadResolved.ref,
              lookup,
            )
          ) {
            order.teamLeadAccountId = leadNumericId
            order.teamLeadEmail = cleanLeadEmail
            order.teamLeadName = leadName
            order.teamLeadHistory.unshift({
              id: `tlh-${Date.now().toString().slice(-6)}`,
              previousLeadAccountId: prevAccountId,
              previousLeadEmail: prevEmail,
              previousLeadName: prevName,
              newLeadAccountId: leadNumericId,
              newLeadEmail: cleanLeadEmail,
              newLeadName: leadName,
              changedByAccountId: actorNumericId,
              changedByEmail: actor.email,
              changedByName: actor.name,
              changedAt: now,
              reason:
                payload.reason?.trim() || "Confirmed in Crew & Scheduling",
            })
          } else {
            if (leadNumericId !== undefined && order.teamLeadAccountId === undefined) {
              order.teamLeadAccountId = leadNumericId
            }
            order.teamLeadEmail = cleanLeadEmail
            order.teamLeadName = leadName
          }

          for (const job of draft.fabricationJobs) {
            if (job.eventId !== payload.eventId) continue
            const wasUsingInherited =
              (!job.productionLeadEmail && !job.productionLeadAccountId) ||
              matchesAccountRef(
                { accountId: job.productionLeadAccountId, email: job.productionLeadEmail },
                { accountId: prevAccountId, email: prevEmail },
                lookup,
              )
            job.inheritedLeadAccountId = leadNumericId
            job.inheritedLeadEmail = cleanLeadEmail
            job.inheritedLeadName = leadName
            if (wasUsingInherited) {
              job.productionLeadAccountId = leadNumericId
              job.productionLeadEmail = cleanLeadEmail
              job.productionLeadName = leadName
            }
          }
        }

        for (const {
          job,
          spec,
          cleanParticipants,
          participantRefs,
          cleanJobLead,
          jobLeadResolved,
        } of validatedJobs) {
          const allParticipantIds = participantRefs
            .map((p) => p.numericId)
            .filter((id): id is number => typeof id === "number")
          job.participantAccountIds =
            allParticipantIds.length === cleanParticipants.length && allParticipantIds.length > 0
              ? allParticipantIds
              : undefined
          job.participantEmails = cleanParticipants
          job.assignedCrewAccountIds =
            allParticipantIds.length === cleanParticipants.length && allParticipantIds.length > 0
              ? [...allParticipantIds]
              : undefined
          job.assignedCrewEmails = cleanParticipants
          const hasDemoFlagUnresolved = (job.migrationReviewFlags ?? []).some(
            (f) => f.code === "DEMO_ACCOUNT_ASSIGNED" && !f.resolvedAt,
          )
          if (
            cleanParticipants.length > 0 &&
            (!cleanParticipants.includes("crew@demo.com") ||
              !hasDemoFlagUnresolved)
          ) {
            for (const f of job.migrationReviewFlags ?? []) {
              if (f.code === "UNCONFIRMED_PARTICIPANTS" && !f.resolvedAt) {
                f.resolvedAt = now
                f.resolvedByEmail = actor.email
                f.resolvedByName = actor.name
                f.resolutionNotes =
                  "Confirmed production participants from active Event Crew Roster."
              }
            }
          }

          job.productionWindow = {
            startDate: payload.startDate,
            deadlineDate: payload.deadlineDate,
            availableProductionDays: payload.availableProductionDays,
            confirmed: true,
            ...(actorNumericId !== undefined ? { confirmedByAccountId: actorNumericId } : {}),
            confirmedByEmail: actor.email,
            confirmedByName: actor.name,
            confirmedAt: now,
          }
          job.estimatedHoursPerUnitOrSet = spec.estimatedHoursPerUnitOrSet
          job.estimateBasis = spec.estimateBasis
          job.spec.estimatedHoursPerUnitOrSet = spec.estimatedHoursPerUnitOrSet
          job.spec.estimateBasis = spec.estimateBasis
          if (spec.assignmentMode) {
            job.assignmentMode = spec.assignmentMode
          }
          if (spec.productionLeadEmail !== undefined) {
            const matchedMember = jobLeadResolved
              ? roster.find(
                (r) =>
                  !r.removedAt &&
                  matchesAccountRef(
                    { accountId: r.crewAccountId, email: r.crewEmail },
                    jobLeadResolved.ref,
                    lookup,
                  ),
              )
              : undefined
            const matchedLeadAcc =
              jobLeadResolved?.numericId !== undefined
                ? activeCrew.find((c) => Number(c.id) === jobLeadResolved.numericId)
                : activeCrewByEmail.get(cleanJobLead)
            job.productionLeadAccountId = jobLeadResolved?.numericId
            job.productionLeadEmail = cleanJobLead || undefined
            job.productionLeadName = cleanJobLead
              ? matchedLeadAcc?.name ||
              matchedMember?.crewName ||
              cleanJobLead
              : undefined
          }
          job.needsWarehouseReview = hasUnresolvedMigrationFlag(
            job.migrationReviewFlags,
          )
          job.updatedAt = now
        }

        delete order.crewShortageFlaggedAt
        return { ok: true }
      },
      { rollbackOnStorageFailure: true, policy: operationPolicy("deployment:manage", "warehouse", "confirm event crew plan", actor) },
    )
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error && err.message
          ? `Could not save crew plan (${err.message}). Previous plan was left intact.`
          : "Could not save crew plan to storage. Previous plan was left intact.",
    }
  }
}

/**
 * Warehouse Operations Manager:
 * Enters missing attendance on a scheduled past/today day when no report exists.
 */
export async function enterAttendanceAsManager(
  actor: OpsActor,
  payload: {
    eventId: string
    jobId?: string
    crewAccountId?: number | string | null
    crewEmail: string
    crewName?: string
    manilaDate: string
    attendance: "Present" | "Absent"
    reason: string
    plannedHours?: number
    todayKey?: string
  },
): Promise<{ ok: true; log: WorkerContributionLog } | { ok: false; error: string }> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only the Warehouse Operations Manager can enter missing attendance.",
    }
  }
  const dateKey = payload.manilaDate.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    return { ok: false, error: "Invalid attendance date." }
  }
  if (payload.todayKey && dateKey > payload.todayKey) {
    return {
      ok: false,
      error: "Cannot enter attendance for a future scheduled date.",
    }
  }
  const cleanReason = payload.reason.trim()
  if (cleanReason.length < 3 || cleanReason.length > 240) {
    return {
      ok: false,
      error: "Enter a short reason (3 to 240 characters).",
    }
  }
  const crewEmail = payload.crewEmail.trim().toLowerCase()
  const explicitAccountId = normalizeAccountId(payload.crewAccountId)
  if (!crewEmail && explicitAccountId === null) {
    return { ok: false, error: "Crew member identity is required." }
  }

  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }
    if (order.warehouseClosed) {
      return {
        ok: false,
        error: "Cannot enter attendance after Warehouse event accountability is closed.",
      }
    }

    const job = payload.jobId
      ? draft.fabricationJobs.find((j) => j.id === payload.jobId)
      : undefined
    if (payload.jobId && (!job || job.eventId !== payload.eventId)) {
      return { ok: false, error: "Production job not found for this event." }
    }

    const lookup = currentAccountLookup()
    if (explicitAccountId !== null && crewEmail) {
      const byIdAcc = lookup.byId.get(explicitAccountId)
      const byEmailAcc = lookup.byEmail.get(crewEmail)
      if (byEmailAcc && byEmailAcc.id !== explicitAccountId) {
        return {
          ok: false,
          error: "Selected crew member identity does not match the current owner of that email. Refresh the schedule and try again.",
        }
      }
      if (byIdAcc && normalizeEmailAddress(byIdAcc.email) !== crewEmail) {
        return {
          ok: false,
          error: "Selected crew member identity is out of date because that account changed email. Refresh the schedule and try again.",
        }
      }
    }

    const workerRef = toActorIdentityRef(
      { accountId: explicitAccountId, email: crewEmail },
      lookup,
    )
    const workerNumericId =
      typeof workerRef.accountId === "number" ? workerRef.accountId : undefined
    if (
      explicitAccountId === null &&
      lookup.byId.size > 0 &&
      workerNumericId === undefined
    ) {
      return {
        ok: false,
        error: "Crew member account could not be resolved.",
      }
    }

    const eligibility = evaluateAttendanceEligibility({
      order,
      job,
      workerRef,
      dateKey,
      lookup,
    })
    if (!eligibility.eligible) {
      return {
        ok: false,
        error: eligibility.reason,
      }
    }

    const targetList = job
      ? (job.contributions ?? (job.contributions = []))
      : (order.eventContributions ?? (order.eventContributions = []))

    const alreadyExists = targetList.some(
      (c) =>
        matchesAccountRef({ accountId: c.crewAccountId, email: c.crewEmail }, workerRef, lookup) &&
        c.manilaDate === dateKey,
    )
    if (alreadyExists) {
      return {
        ok: false,
        error: "An attendance report already exists for this crew member on this date.",
      }
    }

    const matchedAssignment = job
      ? (job.assignments ?? []).find((a) =>
        matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, workerRef, lookup),
      )
      : (order.eventAssignments ?? []).find((a) =>
        matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, workerRef, lookup),
      ) ??
      (order.crewAssignments ?? []).find(
        (a) =>
          !a.cancelledAt &&
          matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, workerRef, lookup),
      )

    const resolvedAcc =
      workerNumericId !== undefined ? lookup.byId.get(workerNumericId) : undefined
    const effectiveEmail =
      (resolvedAcc ? normalizeEmailAddress(resolvedAcc.email) : crewEmail) || crewEmail
    const effectiveName =
      (resolvedAcc ? accountName(resolvedAcc) : "") || payload.crewName?.trim() || effectiveEmail
    const actorNumericId = resolveOpsAccountId(actor, lookup)

    const now = new Date().toISOString()
    const historyEntry: AttendanceDecisionHistoryEntry = {
      action: "Manager Entered",
      ...(actorNumericId !== undefined ? { actorAccountId: actorNumericId } : {}),
      actorEmail: actor.email,
      actorName: actor.name,
      at: now,
      note: cleanReason,
    }
    const log: WorkerContributionLog = {
      id: `wcl-mgr-${Date.now().toString(36)}-${targetList.length + 1}`,
      assignmentId:
        matchedAssignment?.id ??
        (job ? `mgr-job-${job.id}` : `mgr-onsite-${order.eventId}`),
      eventId: order.eventId,
      ...(job ? { jobId: job.id } : {}),
      ...(workerNumericId !== undefined ? { crewAccountId: workerNumericId } : {}),
      crewEmail: effectiveEmail,
      crewName: effectiveName,
      manilaDate: dateKey,
      attendance: payload.attendance,
      actualProductiveHours:
        payload.attendance === "Present"
          ? (payload.plannedHours && payload.plannedHours > 0
            ? payload.plannedHours
            : 8)
          : 0,
      contributionSummary: cleanReason,
      photoUrls: [],
      ...(actorNumericId !== undefined ? { submittedByAccountId: actorNumericId } : {}),
      submittedByEmail: actor.email,
      submittedByName: actor.name,
      submittedAt: now,
      updatedAt: now,
      status: "Submitted",
      enteredByManager: true,
      managerNote: cleanReason,
      ...(actorNumericId !== undefined ? { enteredByAccountId: actorNumericId } : {}),
      enteredByEmail: actor.email,
      enteredByName: actor.name,
      decisionHistory: [historyEntry],
    }

    targetList.push(log)
    return { ok: true, log }
  }, { policy: operationPolicy("deployment:manage", "warehouse", "enter attendance as manager", actor) })
}

/**
 * Warehouse Operations Manager:
 * Sends a crew-submitted attendance report back for correction with a reason,
 * preserving the original crew submission and appending to decision history.
 */
export async function sendBackAttendanceReport(
  actor: OpsActor,
  payload: {
    reportId: string
    reason: string
  },
): Promise<{ ok: true; log: WorkerContributionLog } | { ok: false; error: string }> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only the Warehouse Operations Manager can send back attendance reports.",
    }
  }
  const cleanReason = payload.reason.trim()
  if (cleanReason.length < 3 || cleanReason.length > 240) {
    return {
      ok: false,
      error: "Enter a short reason (3 to 240 characters).",
    }
  }

  return mutateOperationsStoreCoordinated((draft) => {
    let foundLog: WorkerContributionLog | undefined
    let foundJob: FabricationJob | undefined
    let foundOrder = undefined as (typeof draft.orderRequests)[number] | undefined

    for (const order of draft.orderRequests) {
      const hit = (order.eventContributions ?? []).find(
        (c) => c.id === payload.reportId,
      )
      if (hit) {
        foundLog = hit
        foundOrder = order
        break
      }
    }

    if (!foundLog) {
      for (const job of draft.fabricationJobs) {
        const hit = (job.contributions ?? []).find(
          (c) => c.id === payload.reportId,
        )
        if (hit) {
          foundLog = hit
          foundJob = job
          foundOrder = draft.orderRequests.find(
            (o) => o.eventId === job.eventId,
          )
          break
        }
      }
    }

    if (!foundLog) {
      return { ok: false, error: "Attendance report not found." }
    }
    if (foundOrder?.warehouseClosed) {
      return {
        ok: false,
        error: "Cannot send back attendance after Warehouse event accountability is closed.",
      }
    }
    if (foundLog.enteredByManager) {
      return {
        ok: false,
        error: "Manager-entered attendance reports cannot be sent back.",
      }
    }
    if ((foundLog.status ?? "Submitted") !== "Submitted") {
      return {
        ok: false,
        error: "Only submitted attendance reports can be sent back.",
      }
    }

    const now = new Date().toISOString()
    const existingHistory = foundLog.decisionHistory ?? [
      {
        action: "Submitted" as const,
        actorEmail: foundLog.submittedByEmail,
        actorName: foundLog.submittedByName,
        at: foundLog.submittedAt,
        note: foundLog.contributionSummary || undefined,
      },
    ]

    foundLog.status = "Sent back"
    foundLog.sendBackReason = cleanReason
    foundLog.sentBackAt = now
    foundLog.sentBackByEmail = actor.email
    foundLog.sentBackByName = actor.name
    foundLog.updatedAt = now
    foundLog.decisionHistory = [
      ...existingHistory,
      {
        action: "Sent Back",
        actorEmail: actor.email,
        actorName: actor.name,
        at: now,
        note: cleanReason,
      },
    ]

    // Reopen linked assignment if it was awaiting Warehouse confirmation so crew can resubmit
    const assignmentList = foundJob
      ? (foundJob.assignments ?? [])
      : (foundOrder?.eventAssignments ?? [])
    const linkedAssignment = assignmentList.find(
      (a) => a.id === foundLog?.assignmentId,
    )
    if (linkedAssignment && linkedAssignment.status === "Submitted") {
      linkedAssignment.status = "In Progress"
      linkedAssignment.updatedAt = now
    }

    return { ok: true, log: foundLog }
  }, { policy: operationPolicy("deployment:manage", "warehouse", "send back attendance report", actor) })
}

/**
 * Production Team Lead (scoped to assigned job) or Onsite Event Lead (scoped to assigned event):
 * Records or updates daily roster attendance in `WorkerContributionLog` for each assigned member
 * of that specific job (`Production`) or event (`Onsite`) on `manilaDate`, syncing directly to Warehouse.
 */
export async function saveLeadAttendanceRoster(
  actor: OpsActor,
  payload: {
    eventId: string
    workGroup: "Production" | "Onsite"
    jobId?: string
    manilaDate: string
    entries: {
      crewAccountId?: number
      crewEmail: string
      crewName: string
      present: boolean
      hours?: number
      note?: string
    }[]
  },
): Promise<{ ok: true; updatedCount: number; alreadyRecorded?: boolean } | { ok: false; error: string }> {
  const dateKey = payload.manilaDate.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    return { ok: false, error: "Invalid Asia/Manila attendance date." }
  }
  if (!Array.isArray(payload.entries) || payload.entries.length === 0) {
    return { ok: false, error: "No crew members on this attendance roster." }
  }

  return withOperationsAndAuthLocks(async (ctx) => {
    let eventLabel = payload.eventId
    let didMutate = false
    const operationId = `lead-attendance:${payload.eventId}:${payload.jobId ?? "onsite"}:${dateKey}`
    const txTime = new Date().toISOString()
    const res = await mutateOperationsStoreCoordinated<{ ok: true; updatedCount: number; alreadyRecorded?: boolean } | { ok: false; error: string }>((draft) => {
      const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
      if (!order) return { ok: false, error: "Event Order Request not found." }
      eventLabel = `${order.eventTitle} (${order.eventId})`

      if (order.warehouseClosed) {
        return {
          ok: false,
          error: "Cannot save attendance after Warehouse event accountability is closed.",
        }
      }

      const actorEmail = actor.email.trim().toLowerCase()
      const job = payload.workGroup === "Production"
        ? draft.fabricationJobs.find((j) => j.id === payload.jobId && j.eventId === payload.eventId)
        : undefined

      if (payload.workGroup === "Production") {
        if (!job) {
          return { ok: false, error: "Production job not found for this event." }
        }
        const isProdLead = matchesAccountRef(
          {
            accountId: job.productionLeadAccountId ?? job.inheritedLeadAccountId,
            email: job.productionLeadEmail ?? job.inheritedLeadEmail,
          },
          actor,
        )
        if (!isProdLead) {
          return {
            ok: false,
            error: `Only the assigned Production Team Lead (${job.productionLeadName || "Unassigned"}) can record attendance for ${job.spec.name}.`,
          }
        }
      } else {
        const isOnsiteLead = matchesAccountRef(
          { accountId: order.teamLeadAccountId, email: order.teamLeadEmail },
          actor,
        )
        if (!isOnsiteLead) {
          return {
            ok: false,
            error: `Only the designated Onsite Event Lead (${order.teamLeadName || "Unassigned"}) can record onsite attendance for ${order.eventTitle}.`,
          }
        }
      }

      const directory = currentAccountLookup()
      const actorNumericId = resolveOpsAccountId(actor, directory)
      const targetList = job
        ? (job.contributions ?? (job.contributions = []))
        : (order.eventContributions ?? (order.eventContributions = []))

      const members: {
        entry: (typeof payload.entries)[number]
        worker: AccountIdentityRef
        workerNumericId?: number
        effectiveEmail: string
        effectiveName: string
        attendance: "Present" | "Absent"
        hours: number
        summary: string
        skipIdentical: boolean
      }[] = []
      const seenKeys = new Set<string>()

      for (const entry of payload.entries) {
        const rawEmail = entry.crewEmail.trim().toLowerCase()
        const explicitId = normalizeAccountId(entry.crewAccountId)
        if (!rawEmail && explicitId === null) {
          return { ok: false, error: "Every attendance entry must identify a crew member." }
        }
        if (explicitId !== null && rawEmail) {
          const emailOwner = directory.byEmail.get(rawEmail)
          if (emailOwner && emailOwner.id !== explicitId) {
            return {
              ok: false,
              error: `Attendance entry for ${entry.crewName || rawEmail} conflicts with current account ownership. Refresh and try again.`,
            }
          }
        }
        let workerNumericId: number | undefined = explicitId ?? undefined
        if (workerNumericId === undefined && rawEmail) {
          workerNumericId = resolveAccountByEmailUnambiguously(rawEmail, directory)?.id
        }
        if (workerNumericId === undefined && directory.byId.size > 0 && directory.byEmail.has(rawEmail)) {
          return {
            ok: false,
            error: `Could not unambiguously resolve account identity for ${entry.crewName || rawEmail}.`,
          }
        }
        const worker: AccountIdentityRef = {
          ...(workerNumericId !== undefined ? { accountId: workerNumericId } : {}),
          email: rawEmail,
        }
        const resolvedAcc = workerNumericId !== undefined ? directory.byId.get(workerNumericId) : undefined
        const effectiveEmail =
          (resolvedAcc ? normalizeEmailAddress(resolvedAcc.email) : rawEmail) || rawEmail
        const effectiveName = (resolvedAcc ? accountName(resolvedAcc) : "") || entry.crewName.trim() || effectiveEmail
        const dedupeKey =
          workerNumericId !== undefined ? `id:${workerNumericId}` : `email:${effectiveEmail}`
        if (seenKeys.has(dedupeKey)) {
          return {
            ok: false,
            error: `Duplicate attendance entry for ${effectiveName}.`,
          }
        }
        seenKeys.add(dedupeKey)

        const eligibility = evaluateAttendanceEligibility({
          order,
          job,
          workerRef: worker,
          dateKey,
          lookup: directory,
        })
        if (!eligibility.eligible) {
          return { ok: false, error: "Only crew scheduled on this date can be marked." }
        }

        const scheduledHours = (job ? (job.schedules ?? []) : (order.eventSchedules ?? []))
          .filter(
            (s) =>
              s.status === "scheduled" &&
              matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, worker, directory),
          )
          .reduce((sum, s) => sum + (s.dailyProductiveHoursByManilaDate?.[dateKey] ?? 0), 0)

        const attendance: "Present" | "Absent" = entry.present ? "Present" : "Absent"
        const hours = entry.present
          ? Math.max(0, Number.isFinite(entry.hours) ? Number(entry.hours) : scheduledHours > 0 ? scheduledHours : 8)
          : 0
        const trimmedNote = entry.note?.trim() ?? ""
        const summary =
          trimmedNote ||
          `${payload.workGroup} attendance marked ${attendance} by ${actor.name} on ${dateKey}.`

        const existingLog = targetList.find(
          (c) =>
            matchesAccountRef({ accountId: c.crewAccountId, email: c.crewEmail }, worker, directory) &&
            c.manilaDate === dateKey,
        )
        if (existingLog?.enteredByManager) {
          return {
            ok: false,
            error: `Attendance for ${effectiveName} was already entered by a manager and cannot be overwritten.`,
          }
        }
        let skipIdentical = false
        if (existingLog) {
          const existingStatus = existingLog.status ?? "Submitted"
          if (existingStatus === "Submitted") {
            const isIdentical =
              existingLog.attendance === attendance &&
              existingLog.actualProductiveHours === hours &&
              (trimmedNote === "" || existingLog.contributionSummary === trimmedNote)
            if (!isIdentical) {
              return {
                ok: false,
                error: `Attendance for ${effectiveName} on ${dateKey} was already submitted (${existingLog.attendance}) and cannot be overwritten.`,
              }
            }
            skipIdentical = true
          } else if (existingStatus !== "Saved" && existingStatus !== "Sent back") {
            return {
              ok: false,
              error: `Attendance for ${effectiveName} on ${dateKey} cannot be updated in its current status.`,
            }
          }
        }

        members.push({
          entry,
          worker,
          workerNumericId,
          effectiveEmail,
          effectiveName,
          attendance,
          hours,
          summary,
          skipIdentical,
        })
      }

      const now = new Date().toISOString()
      let updatedCount = 0

      for (const {
        worker,
        workerNumericId,
        effectiveEmail,
        effectiveName,
        attendance,
        hours,
        summary,
        skipIdentical,
      } of members) {
        if (skipIdentical) continue

        const existing = targetList.find(
          (c) =>
            matchesAccountRef({ accountId: c.crewAccountId, email: c.crewEmail }, worker, directory) &&
            c.manilaDate === dateKey,
        )
        if (existing?.enteredByManager) {
          continue
        }

        const matchedAssignment = job
          ? (job.assignments ?? []).find((a) =>
            matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, worker, directory),
          )
          : (order.eventAssignments ?? []).find((a) =>
            matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, worker, directory),
          ) ??
          (order.crewAssignments ?? []).find(
            (a) =>
              !a.cancelledAt &&
              matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, worker, directory),
          )

        if (existing) {
          const prevHistory = existing.decisionHistory ?? [
            {
              action: "Submitted" as const,
              ...(existing.submittedByAccountId !== undefined
                ? { actorAccountId: existing.submittedByAccountId }
                : {}),
              actorEmail: existing.submittedByEmail,
              actorName: existing.submittedByName,
              at: existing.submittedAt,
              note: existing.contributionSummary || undefined,
            },
            ...(existing.status === "Sent back" && existing.sentBackAt
              ? [
                  {
                    action: "Sent Back" as const,
                    ...(existing.sentBackByAccountId !== undefined
                      ? { actorAccountId: existing.sentBackByAccountId }
                      : {}),
                    actorEmail: existing.sentBackByEmail || "",
                    actorName: existing.sentBackByName || "Warehouse Manager",
                    at: existing.sentBackAt,
                    note: existing.sendBackReason,
                  },
                ]
              : []),
          ]
          if (workerNumericId !== undefined && existing.crewAccountId === undefined) {
            existing.crewAccountId = workerNumericId
          }
          existing.crewEmail = effectiveEmail
          existing.crewName = effectiveName
          existing.attendance = attendance
          existing.actualProductiveHours = hours
          existing.contributionSummary = summary
          if (actorNumericId !== undefined) {
            existing.submittedByAccountId = actorNumericId
          }
          existing.submittedByEmail = actorEmail
          existing.submittedByName = actor.name
          existing.submittedAt = now
          existing.updatedAt = now
          existing.status = "Submitted"
          existing.decisionHistory = [
            ...prevHistory,
            {
              action: "Submitted",
              ...(actorNumericId !== undefined ? { actorAccountId: actorNumericId } : {}),
              actorEmail,
              actorName: actor.name,
              at: now,
              note: `${payload.workGroup} roster attendance updated (${attendance})`,
            },
          ]
        } else {
          targetList.push({
            id: `wcl-lead-${Date.now().toString(36)}-${targetList.length + 1}-${updatedCount + 1}`,
            assignmentId:
              matchedAssignment?.id ??
              (job ? `lead-job-${job.id}` : `lead-onsite-${order.eventId}`),
            eventId: order.eventId,
            ...(job ? { jobId: job.id } : {}),
            ...(workerNumericId !== undefined ? { crewAccountId: workerNumericId } : {}),
            crewEmail: effectiveEmail,
            crewName: effectiveName,
            manilaDate: dateKey,
            attendance,
            actualProductiveHours: hours,
            contributionSummary: summary,
            photoUrls: [],
            ...(actorNumericId !== undefined ? { submittedByAccountId: actorNumericId } : {}),
            submittedByEmail: actorEmail,
            submittedByName: actor.name,
            submittedAt: now,
            updatedAt: now,
            status: "Submitted",
            decisionHistory: [
              {
                action: "Submitted",
                ...(actorNumericId !== undefined ? { actorAccountId: actorNumericId } : {}),
                actorEmail,
                actorName: actor.name,
                at: now,
                note: `${payload.workGroup} roster attendance (${attendance})`,
              },
            ],
          })
        }
        updatedCount += 1
      }

      if (updatedCount === 0) {
        if (members.length > 0 && members.every((m) => m.skipIdentical)) {
          return { ok: true, updatedCount: 0, alreadyRecorded: true }
        }
        return { ok: false, error: "No attendance entries were saved." }
      }

      didMutate = true
      return { ok: true, updatedCount }
    }, {
      operationId,
      policy: operationPolicy("deployment:crew", "crew", "save lead attendance roster", actor),
      onPersistedAudit: () => didMutate ? ({
        operationId,
        actor,
        fallbackRole: "Ground Crew",
        action: "Production job updated",
        target: { type: payload.workGroup === "Production" ? "production" : "order", id: payload.jobId ?? payload.eventId, label: eventLabel },
        description: `Submitted ${payload.workGroup} attendance roster for ${eventLabel} (${dateKey}).`,
        createdAt: txTime,
      }) : null,
    }, ctx)

    if (res.ok && (res as { savedToStorage?: boolean }).savedToStorage !== false && !res.alreadyRecorded) {
      const auditRes = await recordOperationsAuditWithRecovery({
        operationId,
        actor,
        fallbackRole: "Ground Crew",
        action: "Production job updated",
        target: { type: payload.workGroup === "Production" ? "production" : "order", id: payload.jobId ?? payload.eventId, label: eventLabel },
        description: `Submitted ${payload.workGroup} attendance roster for ${eventLabel} (${dateKey}).`,
        createdAt: txTime,
      }, ctx)
      if (!auditRes.ok) {
        return { ok: false, error: auditRes.error }
      }
    }

    return res
  })
}
