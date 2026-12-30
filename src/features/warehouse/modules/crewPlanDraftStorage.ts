import { qualityInspectionEnabled } from "../../../operations/quality-inspection"
import { DEMO_STATE_RESET_EVENT } from "../../../auth/store"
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

function readAllDrafts(): Record<string, CrewPlanDraftRecord> {
  if (typeof window === "undefined") return {}
  try {
    const raw = window.localStorage.getItem(CREW_PLAN_DRAFTS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {}
    }
    return parsed as Record<string, CrewPlanDraftRecord>
  } catch {
    return {}
  }
}

function writeAllDrafts(drafts: Record<string, CrewPlanDraftRecord>): void {
  if (typeof window === "undefined") return
  try {
    if (Object.keys(drafts).length === 0) {
      window.localStorage.removeItem(CREW_PLAN_DRAFTS_KEY)
    } else {
      window.localStorage.setItem(CREW_PLAN_DRAFTS_KEY, JSON.stringify(drafts))
    }
  } catch {
    // ignore storage quota errors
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

export function getCrewPlanDraft(eventId: string): CrewPlanDraftRecord | null {
  if (!eventId) return null
  const all = readAllDrafts()
  const entry = all[eventId]
  return entry && entry.eventId === eventId ? entry : null
}

export function saveCrewPlanDraft(draft: CrewPlanDraftRecord): void {
  if (!draft.eventId) return
  const all = readAllDrafts()
  all[draft.eventId] = draft
  writeAllDrafts(all)
}

export function clearCrewPlanDraft(eventId: string): void {
  if (!eventId) return
  const all = readAllDrafts()
  if (!(eventId in all)) return
  delete all[eventId]
  writeAllDrafts(all)
}

export function clearAllCrewPlanDrafts(): void {
  writeAllDrafts({})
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

  const bookingsMap = getCrewBookingsForRange(
    state,
    checkStart,
    checkEnd,
    order.eventId,
  )

  const leaveOverlapByEmail = new Map<string, string>()
  for (const leave of approvedLeaves) {
    const key = leave.crewEmail.trim().toLowerCase()
    if (!key) continue
    if (leave.startDate <= checkEnd && leave.endDate >= checkStart) {
      leaveOverlapByEmail.set(key, `${leave.startDate}–${leave.endDate}`)
    }
  }

  const assignedEmails = new Set<string>()
  for (const jobDraft of Object.values(nextJobDrafts)) {
    for (const email of jobDraft.participants) {
      if (email.trim()) assignedEmails.add(email.trim().toLowerCase())
    }
    if (jobDraft.leadEmail?.trim()) {
      assignedEmails.add(jobDraft.leadEmail.trim().toLowerCase())
    }
  }
  for (const email of draft.onsiteDraftEmails ?? []) {
    if (email.trim()) assignedEmails.add(email.trim().toLowerCase())
  }
  if (draft.onsiteLeadDraft?.trim()) {
    assignedEmails.add(draft.onsiteLeadDraft.trim().toLowerCase())
  }

  for (const email of assignedEmails) {
    const account = activeCrewByEmail.get(email)
    if (!account) {
      reviewIssues.push(
        `${email} is no longer an active Ground Crew account.`,
      )
      continue
    }
    const leaveRange = leaveOverlapByEmail.get(email)
    if (leaveRange) {
      reviewIssues.push(
        `${account.name} has approved leave (${leaveRange}) overlapping this schedule.`,
      )
    }
    const bookings = bookingsMap.get(email) ?? []
    if (bookings.length > 0) {
      reviewIssues.push(
        `${account.name} is booked on ${bookings[0].eventTitle} during this schedule.`,
      )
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
