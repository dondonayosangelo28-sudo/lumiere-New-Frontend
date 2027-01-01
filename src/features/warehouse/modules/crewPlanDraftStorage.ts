import { verifiedStorageSetItem, getStorageErrorMessage } from "../../../operations/storage-errors"
import { withStorageLock, LUMIERE_LOCK_OPS } from "../../../operations/storage-coordination"
import { clearEventCrewShortageFlag } from "../../../operations/store-deployment"
import { enforceOperationsAuthorization, mutateOperationsStore, operationPolicy, readAuthoritativeOperationsStore, type OpsActor } from "../../../operations/store-core"
import { qualityInspectionEnabled } from "../../../operations/quality-inspection"
import { DEMO_STATE_RESET_EVENT } from "../../../auth/store"
import { linkDraftCrew } from "../../../operations/identity-helpers"
import {
  computeProductionDeadlineDateKey,
  type CrewAccountRef,
  type FabricationJob,
  type OperationsStoreState,
  type WarehouseOrderRequest,
} from "../../../operations/store"
import {
  clampOnsiteCrewCount,
  extractManilaDateKey,
  getCrewBookingsForRange,
  getManilaTodayKey,
  getOnsiteGuestRange,
  getOnsiteBookings,
  getValidApprovedLeaves,
  shiftManilaDateKey,
  type ApprovedLeaveSummary,
} from "./crewSchedulingUtils"

export type CrewPlanStepKey = 0 | 1 | 2 | 3

export type CrewPlanJobDraft = {
  estHours: string
  basis: "per-unit" | "complete-set"
  savedCompleteSetTotal?: number
  initialConvertedPerItem?: string
  minCrew: number
  participants: string[]
  leadEmail: string
}

export type CrewPlanDraftRecord = {
  crewIdsByAddress?: Record<string, number>
  eventId: string
  step: CrewPlanStepKey
  maxReachedStep: CrewPlanStepKey
  startDate: string
  deadlineDate: string
  jobDrafts: Record<string, CrewPlanJobDraft>
  onsiteDraftEmails: string[]
  onsiteLeadDraft: string
  desiredOnsiteCount: number
  planGenerated: boolean
  generatedSignature: string | null
  isEditingConfirmed: boolean
  updatedAt: number
}

const CREW_PLAN_DRAFTS_KEY = "lumiere.operations.crewPlanDrafts.v1"


type DraftResult = { ok: true } | { ok: false; error: string }
const draftUnavailable = "Unable to read crew drafts. Reopen the event and try again."
const draftChanged = "The crew draft has changed. Reopen the event to review it."

function readAllDrafts(): Record<string, CrewPlanDraftRecord> {
  const raw = window.localStorage.getItem(CREW_PLAN_DRAFTS_KEY)
  if (raw === null) return {}
  const parsed = JSON.parse(raw)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
      Object.entries(parsed).some(([id, value]) => !value || typeof value !== "object" ||
        !("eventId" in value) || value.eventId !== id)) {
    throw new Error(draftUnavailable)
  }
  return parsed
}

function writeAllDrafts(drafts: Record<string, CrewPlanDraftRecord>): void {
  const storage = window.localStorage
  if (Object.keys(drafts).length) {
    verifiedStorageSetItem(storage, CREW_PLAN_DRAFTS_KEY, JSON.stringify(drafts))
  } else {
    storage.removeItem(CREW_PLAN_DRAFTS_KEY)
    if (storage.getItem(CREW_PLAN_DRAFTS_KEY) !== null) throw new Error("Draft removal failed")
  }
}

if (typeof window !== "undefined") {
  window.addEventListener(DEMO_STATE_RESET_EVENT, () => {
    try {
      window.localStorage.removeItem(CREW_PLAN_DRAFTS_KEY)
    } catch {
      // ignore
    }
  })
}

// Undefined indicates a failed read. Only null means the event has no draft.
export function getCrewPlanDraft(eventId: string): CrewPlanDraftRecord | null | undefined {
  if (!eventId) return null
  try {
    const entry = readAllDrafts()[eventId]
    return entry ? linkDraftCrew(entry) : null
  } catch {
    return undefined
  }
}

function changeDraft(eventId: string, next: CrewPlanDraftRecord | null, expected?: number | null): DraftResult {
  try {
    const all = readAllDrafts()
    if (expected !== undefined && (all[eventId]?.updatedAt ?? null) !== expected) {
      return { ok: false, error: draftChanged }
    }
    if (next) all[eventId] = linkDraftCrew(next, true)
    else if (all[eventId]) delete all[eventId]
    else return { ok: true }
    writeAllDrafts(all)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: getStorageErrorMessage(err, "Could not save crew draft changes. Please try again.") }
  }
}

export function saveCrewPlanDraft(draft: CrewPlanDraftRecord, expected?: number | null) {
  return changeDraft(draft.eventId, draft, expected)
}

export function clearCrewPlanDraft(eventId: string, expected?: number | null) {
  return changeDraft(eventId, null, expected)
}

export function clearAllCrewPlanDrafts(): void {
  writeAllDrafts({})
}

const PENDING_CREW_DISPOSAL_KEY = "lumiere.operations.pendingCrewDisposal.v1"

type PendingCrewDisposalEntry = {
  eventId: string
  expectedDraftUpdatedAt: number | null
  flaggedAt: string
  createdAt: string
}

function readPendingCrewDisposalsWithStatus(): {
  status: "valid" | "missing" | "corrupted" | "inaccessible"
  entries: PendingCrewDisposalEntry[]
} {
  if (typeof window === "undefined") return { status: "missing", entries: [] }
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(PENDING_CREW_DISPOSAL_KEY)
    if (raw === null) return { status: "missing", entries: [] }
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return { status: "corrupted", entries: [] }
    const valid = parsed.filter(
      (e): e is PendingCrewDisposalEntry =>
        Boolean(e && typeof e === "object" && typeof e.eventId === "string" && typeof e.flaggedAt === "string"),
    )
    if (valid.length !== parsed.length) return { status: "corrupted", entries: valid }
    return { status: "valid", entries: valid }
  } catch {
    return { status: raw !== null ? "corrupted" : "inaccessible", entries: [] }
  }
}

function savePendingCrewDisposal(entry: PendingCrewDisposalEntry): boolean {
  if (typeof window === "undefined") return true
  try {
    const read = readPendingCrewDisposalsWithStatus()
    if (read.status === "corrupted" || read.status === "inaccessible") return false
    const next = [...read.entries.filter((e) => e.eventId !== entry.eventId), entry]
    verifiedStorageSetItem(window.localStorage, PENDING_CREW_DISPOSAL_KEY, JSON.stringify(next))
    return true
  } catch {
    return false
  }
}

function clearPendingCrewDisposal(eventId: string): boolean {
  if (typeof window === "undefined") return true
  try {
    const read = readPendingCrewDisposalsWithStatus()
    if (read.status === "corrupted" || read.status === "inaccessible") return false
    const remaining = read.entries.filter((e) => e.eventId !== eventId)
    if (remaining.length === 0) {
      window.localStorage.removeItem(PENDING_CREW_DISPOSAL_KEY)
      return window.localStorage.getItem(PENDING_CREW_DISPOSAL_KEY) === null
    }
    verifiedStorageSetItem(window.localStorage, PENDING_CREW_DISPOSAL_KEY, JSON.stringify(remaining))
    return true
  } catch {
    return false
  }
}

export async function reconcilePendingCrewDisposalsCoordinated(): Promise<boolean> {
  return withStorageLock(LUMIERE_LOCK_OPS, async () => {
    const read = readPendingCrewDisposalsWithStatus()
    if (read.status === "corrupted" || read.status === "inaccessible") return false
    if (read.entries.length === 0) return true
    const current = readAuthoritativeOperationsStore()
    if (!current.ok) return false
    let allOk = true
    for (const entry of read.entries) {
      const draft = getCrewPlanDraft(entry.eventId)
      if (draft === undefined) {
        allOk = false
        continue
      }
      if (draft === null) {
        if (!clearPendingCrewDisposal(entry.eventId)) allOk = false
        continue
      }
      const order = current.state.orderRequests.find((o) => o.eventId === entry.eventId)
      if (!order || order.crewShortageFlaggedAt) {
        if (!clearPendingCrewDisposal(entry.eventId)) allOk = false
        continue
      }
      if (draft.updatedAt === entry.expectedDraftUpdatedAt) {
        try {
          mutateOperationsStore(
            (state) => {
              const latest = state.orderRequests.find((o) => o.eventId === entry.eventId)
              if (latest && !latest.crewShortageFlaggedAt) {
                latest.crewShortageFlaggedAt = entry.flaggedAt
              }
              return { ok: true }
            },
            {
              policy: {
                action: "system:internal",
                allowedRoles: [],
                unauthorizedMessage: "",
              },
              rollbackOnStorageFailure: true,
            },
          )
          if (!clearPendingCrewDisposal(entry.eventId)) allOk = false
        } catch {
          allOk = false
        }
      } else {
        if (!clearPendingCrewDisposal(entry.eventId)) allOk = false
      }
    }
    return allOk
  })
}

// Serialize both steps with operations writes. A failed discard must never queue
// a standalone flag removal that might run after the user resumes editing.
export async function discardCrewPlanDraft(
  actor: OpsActor, eventId: string, expected: number | null, flaggedAt?: string,
): Promise<DraftResult> {
  try {
    return await withStorageLock(LUMIERE_LOCK_OPS, async context => {
      const policy = operationPolicy("deployment:manage", "management", "discard crew drafts", actor)
      const auth = enforceOperationsAuthorization(policy, "submit")
      if (!auth.ok) return auth
      const draft = getCrewPlanDraft(eventId)
      if (draft === undefined) return { ok: false, error: draftUnavailable } as const
      if ((draft?.updatedAt ?? null) !== expected) return { ok: false, error: draftChanged } as const
      const current = readAuthoritativeOperationsStore()
      if (!current.ok) return current
      const order = current.state.orderRequests.find(o => o.eventId === eventId)
      if (!order || order.crewShortageFlaggedAt !== flaggedAt) return { ok: false, error: draftChanged } as const
      if (flaggedAt) {
        savePendingCrewDisposal({
          eventId,
          expectedDraftUpdatedAt: expected,
          flaggedAt,
          createdAt: new Date().toISOString(),
        })
        const cleared = await clearEventCrewShortageFlag(actor, eventId, {
          expectedFlaggedAt: flaggedAt, discardContext: context,
        })
        if (!cleared.ok) {
          clearPendingCrewDisposal(eventId)
          return cleared
        }
      }
      const removed = clearCrewPlanDraft(eventId, expected)
      if (removed.ok) {
        if (flaggedAt) clearPendingCrewDisposal(eventId)
        return removed
      }
      if (!removed.ok && flaggedAt) {
        // Restore the original timestamp only if the draft still exists and no newer flag was set.
        const remaining = getCrewPlanDraft(eventId)
        if (remaining !== null) {
          try {
            mutateOperationsStore(state => {
              const latest = state.orderRequests.find(o => o.eventId === eventId)
              if (latest && !latest.crewShortageFlaggedAt) latest.crewShortageFlaggedAt = flaggedAt
              return { ok: true }
            }, { policy, rollbackOnStorageFailure: true })
            clearPendingCrewDisposal(eventId)
          } catch {
            // Retain PENDING_CREW_DISPOSAL_KEY so startup recovery restores flaggedAt!
          }
        }
      }
      return removed
    })
  } catch (err) {
    return { ok: false, error: getStorageErrorMessage(err, "Unable to discard the crew plan. Please try again.") }
  }
}

export type RevalidatedCrewPlanDraft = {
  draft: CrewPlanDraftRecord
  reviewIssues: string[]
}

export function revalidateRestoredCrewPlanDraft(params: {
  draft: CrewPlanDraftRecord
  state: OperationsStoreState
  order: WarehouseOrderRequest
  eventJobs: ReadonlyArray<FabricationJob>
  availableCrew: ReadonlyArray<CrewAccountRef>
  approvedLeaves?: ReadonlyArray<ApprovedLeaveSummary>
  todayKey?: string
}): RevalidatedCrewPlanDraft {
  const { draft, state, order, eventJobs, availableCrew } = params
  const todayKey = params.todayKey ?? getManilaTodayKey()
  const earliestStartKey = qualityInspectionEnabled ? todayKey : shiftManilaDateKey(todayKey, 1)
  const approvedLeaves =
    params.approvedLeaves ??
    getValidApprovedLeaves(state.leaveLetters, availableCrew)

  const reviewIssues: string[] = []
  const eventDateKey = extractManilaDateKey(order.startDateTime) || todayKey
  const computedDeadline = computeProductionDeadlineDateKey(eventDateKey)

  let nextDeadline = draft.deadlineDate || computedDeadline
  let nextStart = draft.startDate || ""

  // 1. Revalidate production dates (for events with fabrication jobs)
  if (eventJobs.length > 0) {
    if (draft.deadlineDate && draft.deadlineDate !== computedDeadline) {
      reviewIssues.push(
        `Event date changed — production deadline updated to ${computedDeadline}.`,
      )
    }
    nextDeadline = computedDeadline
    if (!nextStart) {
      const twoWeekStart = shiftManilaDateKey(nextDeadline, -14)
      nextStart =
        twoWeekStart >= earliestStartKey
          ? twoWeekStart
          : earliestStartKey <= nextDeadline
            ? earliestStartKey
            : nextDeadline
    }
    if (nextStart < earliestStartKey) {
      reviewIssues.push(
        `Saved production start date (${nextStart}) is now in the past and needs review.`,
      )
    } else if (nextStart > nextDeadline) {
      reviewIssues.push(
        `Saved production start date (${nextStart}) is after the production deadline (${nextDeadline}).`,
      )
    }
  }

  // 2. Revalidate jobs against current eventJobs
  const currentJobIds = new Set(eventJobs.map((j) => j.id))
  const draftJobIds = Object.keys(draft.jobDrafts ?? {})
  const removedJobIds = draftJobIds.filter((id) => !currentJobIds.has(id))
  const addedJobs = eventJobs.filter((j) => !(j.id in (draft.jobDrafts ?? {})))

  if (removedJobIds.length > 0 || addedJobs.length > 0) {
    reviewIssues.push(
      "Custom fabrication jobs changed since this draft was saved.",
    )
  }

  const nextJobDrafts: Record<string, CrewPlanJobDraft> = {}
  for (const job of eventJobs) {
    const existing = draft.jobDrafts?.[job.id]
    if (existing) {
      nextJobDrafts[job.id] = {
        ...existing,
        participants: [...(existing.participants ?? [])],
      }
    } else {
      const est =
        job.estimatedHoursPerUnitOrSet ?? job.spec.estimatedHoursPerUnitOrSet
      const rawBasis = job.estimateBasis ?? job.spec.estimateBasis ?? "per-unit"
      const qty = Math.max(1, job.spec.requestedQty)
      const isCompleteSet =
        rawBasis === "complete-set" && est !== undefined && qty > 1
      const perItemStr =
        est !== undefined
          ? isCompleteSet
            ? String(Math.round((est / qty) * 100) / 100)
            : String(est)
          : ""
      nextJobDrafts[job.id] = {
        estHours: perItemStr,
        basis: "per-unit",
        savedCompleteSetTotal: isCompleteSet ? est : undefined,
        initialConvertedPerItem: isCompleteSet ? perItemStr : undefined,
        minCrew: Math.max(1, job.spec.defaultSharedShiftMinCrew ?? 1),
        participants: [],
        leadEmail: "",
      }
    }
  }

  // 3. Revalidate crew availability (active accounts, approved leaves, overlapping event bookings)
  const activeCrewByEmail = new Map(
    availableCrew.map((c) => [c.email.trim().toLowerCase(), c]),
  )
  const checkStart =
    eventJobs.length > 0 ? nextStart || eventDateKey : eventDateKey
  const checkEnd =
    eventJobs.length > 0 ? nextDeadline || eventDateKey : eventDateKey

  const productionBookings = getCrewBookingsForRange(
    state, checkStart, checkEnd, order.eventId, approvedLeaves,
  )
  const onsiteBookings = getOnsiteBookings(state, order, approvedLeaves, eventDateKey)

  const productionEmails = new Set<string>()
  for (const job of Object.values(nextJobDrafts)) {
    for (const email of [...job.participants, job.leadEmail]) {
      if (email?.trim()) productionEmails.add(email.trim().toLowerCase())
    }
  }
  const onsiteEmails = new Set([...(draft.onsiteDraftEmails ?? []), draft.onsiteLeadDraft]
    .map(email => email?.trim().toLowerCase()).filter(Boolean))

  for (const email of new Set([...productionEmails, ...onsiteEmails])) {
    const account = activeCrewByEmail.get(email)
    if (!account) {
      reviewIssues.push(email + " is no longer an active Ground Crew account.")
      continue
    }
    const bookings = [
      ...(productionEmails.has(email) ? productionBookings.get(email) ?? [] : []),
      ...(onsiteEmails.has(email) ? onsiteBookings.get(email) ?? [] : []),
    ]
    const conflict = bookings[0]
    if (conflict) {
      reviewIssues.push(conflict.roleLabel === "Approved Leave"
        ? `${account.name} has approved leave (${conflict.startDate}–${conflict.endDate}) overlapping this schedule.`
        : account.name + " is booked on " + conflict.eventTitle + " during this schedule.")
    }
  }

  const safeStep: CrewPlanStepKey =
    eventJobs.length === 0 && draft.step < 2 ? 2 : draft.step
  const safeMaxStep: CrewPlanStepKey =
    eventJobs.length === 0 && draft.maxReachedStep < 2
      ? 2
      : Math.max(safeStep, draft.maxReachedStep) as CrewPlanStepKey

  const guestRange = getOnsiteGuestRange(order.pax)
  const clampedDesiredOnsiteCount = clampOnsiteCrewCount(
    draft.desiredOnsiteCount,
    guestRange,
  )
  const clampedOnsiteDraftEmails =
    draft.onsiteDraftEmails.length > clampedDesiredOnsiteCount
      ? draft.onsiteDraftEmails.slice(0, clampedDesiredOnsiteCount)
      : draft.onsiteDraftEmails
  const clampedOnsiteLeadDraft = clampedOnsiteDraftEmails.some(
    (e) => e.trim().toLowerCase() === (draft.onsiteLeadDraft ?? "").trim().toLowerCase(),
  )
    ? draft.onsiteLeadDraft
    : (clampedOnsiteDraftEmails[0] ?? "")

  return {
    draft: {
      ...draft,
      step: safeStep,
      maxReachedStep: safeMaxStep,
      startDate: nextStart,
      deadlineDate: nextDeadline,
      jobDrafts: nextJobDrafts,
      desiredOnsiteCount: clampedDesiredOnsiteCount,
      onsiteDraftEmails: clampedOnsiteDraftEmails,
      onsiteLeadDraft: clampedOnsiteLeadDraft,
    },
    reviewIssues,
  }
}
