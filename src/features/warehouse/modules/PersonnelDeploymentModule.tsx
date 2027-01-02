import ScrollIndicator, { useScrollIndicator } from "../../../components/ui/ScrollIndicator"
import { qualityInspectionEnabled } from "../../../operations/quality-inspection"
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Popover } from "@base-ui/react/popover"
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock3,
  Image as ImageIcon,
  Info,
  Lock,
  Search,
  SlidersHorizontal,
  Sparkles,
  Truck,
  Users,
  Wrench,
  X,
} from "lucide-react"
import Modal from "../../../components/overlay/Modal"
import type {
  FabricationJob,
  OperationsStoreState,
  WarehouseOrderRequest,
} from "../../../operations/store"

import { accountName } from "../../../auth/store"
import { normalizeAccountId } from "../../../auth/identity"
import { currentAccountLookup, linkDraftCrew } from "../../../operations/identity-helpers"
import { isCrewPlanConfirmedForEmail, isOnsiteWorker } from "../../../operations/crew-plan"
import {
  useCloseOnOverlay,
  useOverlayContainer,
} from "../../../components/overlay/OverlayLayer"
import DatePicker from "../../../components/ui/DatePicker"
import { dropdownSurface } from "../../../components/ui/Dropdown"
import Tooltip from "../../../components/ui/Tooltip"
import {
  Badge,
  Button,
  Card,
  Input,
  PageHeader,
  cx,
} from "../../../components/ui/ui"
import {
  DEFAULT_PRODUCTIVE_HOURS_PER_DAY,
  assessEventOperationalReadiness,
  computeProductionDeadlineDateKey,
  confirmEventCrewPlan,
  flagEventCrewShortage,
  getAvailableGroundCrewAccounts,
  hasInSessionOperationsNavigation,
  useOperationsStore,
  validateStoreSchedulesAndWorkload,
  type EstimateBasis,
  type OperationsNavigationContext,
  type OpsActor,
} from "../../../operations/store"
import { useNotify } from "../warehouse-shared"
import CrewAvailabilityModal from "./CrewAvailabilityModal"
import CrewScheduleTab from "./CrewScheduleTab"
import LeaveLettersTab from "./LeaveLettersTab"
import {
  type CrewPlanJobDraft as JobDraftState,
  buildCrewPlanConfirmPayload,
  buildCrewPlanDraftRecord,
  captureCrewIdsFromPreview,
  captureCrewIdsFromStore,
  clearCrewPlanDraft,
  discardCrewPlanDraft,
  getCrewPlanDraft,
  revalidateRestoredCrewPlanDraft,
  saveCrewPlanDraft,
} from "./crewPlanDraftStorage"
import OnsiteLeaveOverlapAlert from "./OnsiteLeaveOverlapAlert"
import {
  buildAutoAssignPreview,
  clampOnsiteCrewCount,
  extractManilaDateKey,
  formatManilaDateTile,
  formatManilaMonthDay,
  formatManilaShortDate,
  getConfirmedOnsiteLeaveOverlaps,
  getCrewBookingsForRange,
  getEventPlanningStatus,
  getJobHoursAndCrew,
  getManilaTodayKey,
  getOnsiteGuestRange,
  getOnsiteBookings,
  getPhaseFreeCrew,
  getProductionPhaseDateRange,
  getValidApprovedLeaves,
  inclusiveManilaDays,
  isProductionWorkStarted,
  shiftManilaDateKey,
} from "./crewSchedulingUtils"

type TopTab = "planning" | "schedule" | "leave"
type StepKey = 0 | 1 | 2 | 3

type StepOption = {
  key: StepKey
  label: string
}

const STEP_LABELS: StepOption[] = [
  { key: 0, label: "Production window" },
  { key: 1, label: "Labor hours" },
  { key: 2, label: "Crew assignment" },
  { key: 3, label: "Confirm" },
]

export default function PersonnelDeploymentModule({
  actor,
  initialEventId,
  initialJobId: _initialJobId,
  embedded = false,
  onNavigate: _onNavigate,
  onOpenModule: _onOpenModule,
}: {
  actor: OpsActor
  initialEventId?: string
  initialJobId?: string
  embedded?: boolean
  onNavigate?: (
    route: string,
    ctx?: string | Partial<OperationsNavigationContext>,
  ) => void
  onOpenModule?: () => void
}) {
  const state = useOperationsStore()
  const notify = useNotify()
  const availableCrew = getAvailableGroundCrewAccounts()
  const todayKey = getManilaTodayKey()
  const earliestStartKey = qualityInspectionEnabled ? todayKey : shiftManilaDateKey(todayKey, 1)

  const leaveLetters = state.leaveLetters ?? []
  const pendingLeaveCount = leaveLetters.filter(
    (l) => l.status === "Waiting for checking",
  ).length
  const approvedLeaves = useMemo(
    () => getValidApprovedLeaves(leaveLetters, availableCrew),
    [availableCrew, leaveLetters],
  )

  const [topTab, setTopTab] = useState<TopTab>("planning")
  const [crewAvailabilityOpen, setCrewAvailabilityOpen] = useState(false)

  const incomingScrollRef = useRef<HTMLDivElement | null>(null)
  const readIncomingScrollElement = useCallback(() => incomingScrollRef.current, [])
  const {
    thumb: incomingThumb,
    visible: incomingScrollbarVisible,
    sync: syncIncomingScrollMetrics,
    onScroll: handleIncomingListScroll,
  } = useScrollIndicator(readIncomingScrollElement)

  // Incoming events sidebar filters
  const [eventSearch, setEventSearch] = useState("")
  const [eventStatusFilter, setEventStatusFilter] =
    useState<"all" | "Received" | "Planned" | "Confirmed" | "Crew shortage">(
      "all",
    )
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const overlayContainer = useOverlayContainer()
  useCloseOnOverlay(() => setFilterMenuOpen(false))

  const scheduleValidation = useMemo(
    () => validateStoreSchedulesAndWorkload(state),
    [state],
  )
  const conflictEventIds = useMemo(
    () => new Set(scheduleValidation.conflicts.map((c) => c.eventId)),
    [scheduleValidation.conflicts],
  )

  const [selectedEventId, setSelectedEventId] = useState(() => {
    if (
      initialEventId &&
      state.orderRequests.some((o) => o.eventId === initialEventId)
    ) {
      return initialEventId
    }
    return state.orderRequests[0]?.eventId ?? ""
  })

  useEffect(() => {
    if (
      initialEventId &&
      state.orderRequests.some((o) => o.eventId === initialEventId) &&
      (embedded || hasInSessionOperationsNavigation())
    ) {
      setSelectedEventId(initialEventId)
    }
  }, [embedded, initialEventId, state.orderRequests])

  const effectiveEventId = embedded ? (initialEventId ?? "") : selectedEventId
  const order = useMemo(
    () =>
      state.orderRequests.find((o) => o.eventId === effectiveEventId) ??
      (embedded ? undefined : state.orderRequests[0]),
    [embedded, effectiveEventId, state.orderRequests],
  )
  const shortageFlagged = Boolean(order?.crewShortageFlaggedAt)

  const eventJobs = useMemo(
    () =>
      order
        ? state.fabricationJobs.filter((j) => j.eventId === order.eventId)
        : [],
    [order, state.fabricationJobs],
  )

  const eventFilterCounts = useMemo(() => {
    let received = 0
    let crewGenerated = 0
    let confirmed = 0
    let crewShortage = 0
    for (const o of state.orderRequests) {
      const jobs = state.fabricationJobs.filter((j) => j.eventId === o.eventId)
      const status = getEventPlanningStatus(o, jobs)
      if (status === "Received") received++
      else if (status === "Planned") crewGenerated++
      else if (status === "Confirmed") confirmed++
      if (o.crewShortageFlaggedAt || conflictEventIds.has(o.eventId)) crewShortage++
    }
    return {
      all: state.orderRequests.length,
      Received: received,
      Planned: crewGenerated,
      Confirmed: confirmed,
      "Crew shortage": crewShortage,
    }
  }, [conflictEventIds, state.fabricationJobs, state.orderRequests])

  const filteredEvents = useMemo(() => {
    const q = eventSearch.trim().toLowerCase()
    return state.orderRequests.filter((o) => {
      const jobs = state.fabricationJobs.filter((j) => j.eventId === o.eventId)
      const status = getEventPlanningStatus(o, jobs)
      if (eventStatusFilter === "Crew shortage") {
        if (!o.crewShortageFlaggedAt && !conflictEventIds.has(o.eventId)) return false
      } else if (eventStatusFilter !== "all" && status !== eventStatusFilter) {
        return false
      }
      if (
        q &&
        !o.eventTitle.toLowerCase().includes(q) &&
        !o.venue.toLowerCase().includes(q)
      ) {
        return false
      }
      return true
    })
  }, [
    conflictEventIds,
    eventSearch,
    eventStatusFilter,
    state.fabricationJobs,
    state.orderRequests,
  ])

  useEffect(() => {
    syncIncomingScrollMetrics()
    const el = incomingScrollRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      syncIncomingScrollMetrics()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [
    embedded,
    filteredEvents.length,
    syncIncomingScrollMetrics,
    topTab,
  ])

  const eventDateKey = extractManilaDateKey(order?.startDateTime)
  const receivedDateKey = extractManilaDateKey(order?.approvedAt)
  const productionStarted = useMemo(
    () => isProductionWorkStarted(eventJobs),
    [eventJobs],
  )
  const planningStatus = order
    ? getEventPlanningStatus(order, eventJobs)
    : "Received"

  // Stepper & draft state (synchronized synchronously when selected event changes)
  const [syncedEventId, setSyncedEventId] = useState<string | null>(null)
  const [step, setStep] = useState<StepKey>(0)
  const [maxReachedStep, setMaxReachedStep] = useState<StepKey>(0)
  const [startDate, setStartDate] = useState("")
  const [deadlineDate, setDeadlineDate] = useState("")
  const [jobDrafts, setJobDrafts] = useState<Record<string, JobDraftState>>({})
  const [onsiteDraftEmails, setOnsiteDraftEmails] = useState<string[]>([])
  const [onsiteLeadDraft, setOnsiteLeadDraft] = useState("")
  const [draftCrewIds, setDraftCrewIds] = useState<Record<string, number>>({})
  const [desiredOnsiteCount, setDesiredOnsiteCount] = useState(1)
  const [onsiteCountInput, setOnsiteCountInput] = useState("1")
  useEffect(() => {
    setOnsiteCountInput(String(desiredOnsiteCount))
  }, [desiredOnsiteCount])
  const [planGenerated, setPlanGenerated] = useState(false)
  const [isEditingConfirmed, setIsEditingConfirmed] = useState(false)
  const [editResetOpen, setEditResetOpen] = useState(false)
  const [referenceJobId, setReferenceJobId] = useState<string | null>(null)
  const [generatedSignature, setGeneratedSignature] = useState<string | null>(
    null,
  )
  const [planInvalidated, setPlanInvalidated] = useState(false)
  const [confirmModalOpen, setConfirmModalOpen] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [savingPlan, setSavingPlan] = useState(false)
  const [draftReviewIssues, setDraftReviewIssues] = useState<string[]>([])
  const [hasUnsavedDraft, setHasUnsavedDraft] = useState(false)

  const draftVersion = useRef<number | null | undefined>(null)
  const draftWarning = useRef("")
  const discarding = useRef(false)

  // Synchronize drafts in the same render pass whenever the selected event changes
  // so no frame ever pairs the new event header with the previous event's schedule or crew.
  if (order && syncedEventId !== order.eventId) {
    setSyncedEventId(order.eventId)
    const jobs = state.fabricationJobs.filter(
      (j) => j.eventId === order.eventId,
    )
    const evDate = extractManilaDateKey(order.startDateTime) || todayKey
    const computedDeadline = computeProductionDeadlineDateKey(evDate)
    const isConfirmed =
      jobs.length > 0 &&
      jobs.every((j) => Boolean(j.productionWindow?.confirmed))
    const activeRosterCount = (order.eventRoster ?? []).filter(
      (r) => !r.removedAt,
    ).length
    const confirmedNoFab =
      jobs.length === 0 &&
      activeRosterCount > 0 &&
      (Boolean(order.teamLeadEmail) ||
        (order.eventSchedules ?? []).some((s) => s.status === "scheduled"))
    const isConfirmedInStore = jobs.length > 0 ? isConfirmed : confirmedNoFab

    const savedDraft = getCrewPlanDraft(order.eventId)
    draftVersion.current = savedDraft === undefined ? undefined : savedDraft?.updatedAt ?? null
    draftWarning.current = ""
    if (savedDraft && (!isConfirmedInStore || savedDraft.isEditingConfirmed)) {
      const { draft: restored, reviewIssues } = revalidateRestoredCrewPlanDraft({
        draft: savedDraft,
        state,
        order,
        eventJobs: jobs,
        availableCrew,
        approvedLeaves,
        todayKey,
      })
      setStartDate(restored.startDate)
      setDeadlineDate(restored.deadlineDate)
      setJobDrafts(restored.jobDrafts)
      setOnsiteDraftEmails(restored.onsiteDraftEmails)
      setOnsiteLeadDraft(restored.onsiteLeadDraft)
      setDraftCrewIds(restored.crewIdsByAddress ?? {})
      setDesiredOnsiteCount(restored.desiredOnsiteCount)
      setPlanGenerated(restored.planGenerated)
      setGeneratedSignature(restored.generatedSignature)
      setIsEditingConfirmed(restored.isEditingConfirmed)
      setStep(restored.step)
      setMaxReachedStep(restored.maxReachedStep)
      setEditResetOpen(false)
      setReferenceJobId(null)
      setConfirmModalOpen(false)
      setConfirmError(null)
      setPlanInvalidated(false)
      setDraftReviewIssues(reviewIssues)
      setHasUnsavedDraft(true)
    } else {
      if (savedDraft && isConfirmedInStore && !savedDraft.isEditingConfirmed) {
        const removed = clearCrewPlanDraft(order.eventId, draftVersion.current)
        draftVersion.current = removed.ok ? null : undefined
      }
      const savedStart = jobs.find((j) => j.productionWindow?.startDate)
        ?.productionWindow?.startDate
      const savedDeadline = isConfirmed
        ? (jobs.find((j) => j.productionWindow?.deadlineDate)?.productionWindow
          ?.deadlineDate ?? computedDeadline)
        : computedDeadline

      const twoWeekStart = shiftManilaDateKey(savedDeadline, -14)
      const defaultStart =
        twoWeekStart >= earliestStartKey
          ? twoWeekStart
          : earliestStartKey <= savedDeadline
            ? earliestStartKey
            : savedDeadline

      const initialStart = isConfirmed
        ? (savedStart ?? defaultStart)
        : savedStart && savedStart >= earliestStartKey && savedStart <= savedDeadline
          ? savedStart
          : defaultStart

      setStartDate(initialStart <= savedDeadline ? initialStart : savedDeadline)
      setDeadlineDate(savedDeadline)

      const nextDrafts: Record<string, JobDraftState> = {}
      for (const job of jobs) {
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
        nextDrafts[job.id] = {
          estHours: perItemStr,
          basis: "per-unit",
          savedCompleteSetTotal: isCompleteSet ? est : undefined,
          initialConvertedPerItem: isCompleteSet ? perItemStr : undefined,
          minCrew: Math.max(1, job.spec.defaultSharedShiftMinCrew ?? 1),
          participants: [
            ...(job.participantEmails ?? job.assignedCrewEmails ?? []),
          ],
          leadEmail: job.productionLeadEmail ?? job.inheritedLeadEmail ?? "",
        }
      }
      setJobDrafts(nextDrafts)

      const activeRoster = (order.eventRoster ?? [])
        .filter((r) => !r.removedAt && isOnsiteWorker(order, { accountId: r.crewAccountId, email: r.crewEmail }))
        .map((r) => r.crewEmail)
      const guestRange = getOnsiteGuestRange(order.pax)
      setOnsiteDraftEmails(activeRoster)
      setOnsiteLeadDraft(order.teamLeadEmail ?? activeRoster[0] ?? "")
      setDraftCrewIds(captureCrewIdsFromStore({ order, jobs }))
      setDesiredOnsiteCount(
        activeRoster.length > 0 ? activeRoster.length : guestRange.minCrew,
      )
      const hasExistingAssignments =
        isConfirmed ||
        activeRoster.length > 0 ||
        jobs.some(
          (j) => (j.participantEmails?.length ?? j.assignedCrewEmails.length) > 0,
        )
      setPlanGenerated(hasExistingAssignments)
      setIsEditingConfirmed(false)
      setEditResetOpen(false)
      setReferenceJobId(null)
      setConfirmModalOpen(false)
      setConfirmError(null)
      setGeneratedSignature(null)
      setPlanInvalidated(false)
      setDraftReviewIssues([])
      setHasUnsavedDraft(false)

      if (jobs.length === 0) {
        setStep(confirmedNoFab ? 3 : 2)
        setMaxReachedStep(confirmedNoFab ? 3 : 2)
      } else if (
        jobs.every((j) => Boolean(j.productionWindow?.confirmed)) ||
        isProductionWorkStarted(jobs)
      ) {
        setStep(3)
        setMaxReachedStep(3)
      } else {
        setStep(0)
        setMaxReachedStep(0)
      }
    }
  }

  const isConfirmedProductionInStore =
    eventJobs.length > 0 &&
    eventJobs.every((j) => Boolean(j.productionWindow?.confirmed))

  const deadlineUnavailable =
    eventJobs.length > 0 &&
    !isConfirmedProductionInStore &&
    Boolean(deadlineDate) &&
    earliestStartKey > deadlineDate

  const deadlinePassed =
    eventJobs.length > 0 && Boolean(deadlineDate) && deadlineDate < todayKey

  const operationalReadiness = useMemo(() => {
    if (!order || !eventDateKey) return null
    return assessEventOperationalReadiness(
      eventDateKey,
      { eventId: order.eventId, approvedAt: order.approvedAt },
      state,
    )
  }, [eventDateKey, order, state])

  const daysToDeadline = useMemo(() => {
    if (!deadlineDate || !/^\d{4}-\d{2}-\d{2}$/.test(deadlineDate)) return 0
    const a = new Date(`${todayKey}T12:00:00+08:00`).getTime()
    const b = new Date(`${deadlineDate}T12:00:00+08:00`).getTime()
    return Math.round((b - a) / 86_400_000)
  }, [deadlineDate, todayKey])

  const productionDays = useMemo(
    () => inclusiveManilaDays(startDate, deadlineDate),
    [deadlineDate, startDate],
  )

  const isWindowValid =
    eventJobs.length === 0 ||
    (Boolean(startDate) &&
      Boolean(deadlineDate) &&
      !deadlineUnavailable &&
      productionDays > 0 &&
      ((isConfirmedProductionInStore && !isEditingConfirmed) ||
        productionStarted ||
        startDate >= earliestStartKey))

  const laborSummary = useMemo(() => {
    let totalHours = 0
    let allValid = true
    let hasNonPositiveInput = false
    let maxJobMinCrew = eventJobs.length > 0 ? 1 : 0
    const perJob: Record<string, {
      totalHours: number
      neededCrew: number
      validHours: boolean
    }> = {}
    for (const job of eventJobs) {
      const draft = jobDrafts[job.id]
      const rawStr = draft?.estHours?.trim() ?? ""
      if (rawStr !== "") {
        const parsed = Number(rawStr)
        if (!Number.isFinite(parsed) || parsed <= 0) {
          hasNonPositiveInput = true
        }
      }
      const preserveCompleteSet =
        draft?.savedCompleteSetTotal !== undefined &&
        draft.estHours === draft.initialConvertedPerItem
      const estNum = preserveCompleteSet
        ? draft.savedCompleteSetTotal
        : draft?.estHours
          ? Number(draft.estHours)
          : undefined
      const res = getJobHoursAndCrew(
        job,
        estNum,
        preserveCompleteSet ? "complete-set" : "per-unit",
        draft?.minCrew ?? 1,
        Math.max(1, productionDays),
      )
      perJob[job.id] = res
      totalHours += res.totalHours
      maxJobMinCrew = Math.max(maxJobMinCrew, res.neededCrew)
      if (!res.validHours) allValid = false
    }
    const safeDays = Math.max(1, productionDays)
    const recommendedProductionCrew =
      eventJobs.length === 0
        ? 0
        : Math.max(
          maxJobMinCrew,
          Math.ceil(
            totalHours / (DEFAULT_PRODUCTIVE_HOURS_PER_DAY * safeDays),
          ),
        )

    return {
      totalHours: Math.round(totalHours * 100) / 100,
      allValid: eventJobs.length === 0 || allValid,
      hasNonPositiveInput,
      perJob,
      recommendedProductionCrew,
    }
  }, [eventJobs, jobDrafts, productionDays])

  // Crew counts (unique people)
  const uniqueProductionEmails = useMemo(() => {
    const set = new Set<string>()
    for (const job of eventJobs) {
      for (const email of jobDrafts[job.id]?.participants ?? []) {
        set.add(email.toLowerCase())
      }
    }
    return [...set]
  }, [eventJobs, jobDrafts])

  const uniqueEventTeamEmails = useMemo(() => {
    const set = new Set<string>([
      ...uniqueProductionEmails,
      ...onsiteDraftEmails.map((e) => e.toLowerCase()),
    ])
    return [...set]
  }, [onsiteDraftEmails, uniqueProductionEmails])

  // Bookings across other events / leaves for conflict/availability display per phase
  const productionPhaseBookings = useMemo(() => {
    if (!order || eventJobs.length === 0) return new Map()
    const range = getProductionPhaseDateRange(
      order,
      startDate || eventDateKey || todayKey,
      deadlineDate || eventDateKey || todayKey,
    )
    return getCrewBookingsForRange(
      state,
      range.startDate,
      range.endDate,
      order.eventId,
      approvedLeaves,
    )
  }, [approvedLeaves, deadlineDate, eventDateKey, eventJobs.length, order, startDate, state, todayKey])

  const onsitePhaseBookings = useMemo(() => {
    if (!order) return new Map()
    return getOnsiteBookings(state, order, approvedLeaves, startDate || eventDateKey || todayKey)
  }, [approvedLeaves, eventDateKey, order, startDate, state, todayKey])

  const guestStaffing = useMemo(
    () => getOnsiteGuestRange(order?.pax ?? 0),
    [order?.pax],
  )
  const onsiteLeaveOverlaps = useMemo(
    () => getConfirmedOnsiteLeaveOverlaps(state, order, availableCrew),
    [availableCrew, order, state],
  )

  const currentPlanSignature = useMemo(() => {
    const jobParts = eventJobs
      .map((j) => {
        const d = jobDrafts[j.id]
        return `${j.id}:${d?.estHours ?? ""}:${d?.basis ?? "per-unit"}:${d?.minCrew ?? 1}`
      })
      .join(",")
    return `${startDate}|${deadlineDate}|${jobParts}`
  }, [deadlineDate, eventJobs, jobDrafts, startDate])

  const activeRoster = useMemo(
    () => (order?.eventRoster ?? []).filter((r) => !r.removedAt),
    [order?.eventRoster],
  )

  const allConfirmedInStore = useMemo(() => {
    if (!order) return false
    if (eventJobs.length === 0) {
      return (
        activeRoster.length > 0 &&
        (Boolean(order.teamLeadEmail) ||
          (order.eventSchedules ?? []).some((s) => s.status === "scheduled"))
      )
    }
    return eventJobs.every((j) => Boolean(j.productionWindow?.confirmed))
  }, [activeRoster.length, eventJobs, order])

  const effectiveConfirmedLock = allConfirmedInStore && !isEditingConfirmed
  const effectiveProductionStarted =
    productionStarted ||
    (isConfirmedProductionInStore &&
      Boolean(startDate) &&
      startDate <= todayKey)
  const assignmentReadOnly =
    effectiveConfirmedLock || effectiveProductionStarted || deadlinePassed

  const onsiteFreePool = useMemo(
    () => order ? availableCrew.filter(c => !onsitePhaseBookings.has(c.email.trim().toLowerCase())) : [],
    [availableCrew, onsitePhaseBookings, order],
  )

  const productionFreePool = useMemo(() => {
    if (!order || eventJobs.length === 0) return []
    const range = getProductionPhaseDateRange(
      order,
      startDate || eventDateKey || todayKey,
      deadlineDate || eventDateKey || todayKey,
    )
    return getPhaseFreeCrew({
      state,
      order,
      rangeStart: range.startDate,
      rangeEnd: range.endDate,
      availableCrew,
      approvedLeaves,
    })
  }, [
    approvedLeaves,
    availableCrew,
    deadlineDate,
    eventDateKey,
    eventJobs.length,
    order,
    startDate,
    state,
    todayKey,
  ])

  const onsiteShortage = effectiveConfirmedLock
    ? 0
    : Math.max(0, desiredOnsiteCount - onsiteFreePool.length)

  const productionShortage =
    effectiveConfirmedLock || eventJobs.length === 0
      ? 0
      : Math.max(
        0,
        laborSummary.recommendedProductionCrew - productionFreePool.length,
      )

  const hasShortage = onsiteShortage > 0 || productionShortage > 0
  const shortageDetails = hasShortage && (
    <div className="min-w-0 flex-[1_1_26rem] space-y-1.5 text-[13px] leading-5">
      <p className="mb-2 text-sm font-semibold text-red-700 dark:text-red-400">Crew shortage</p>
      {[
        { phase: "Production", required: laborSummary.recommendedProductionCrew, available: productionFreePool.length, missing: productionShortage },
        { phase: "Dispatch & onsite", required: desiredOnsiteCount, available: onsiteFreePool.length, missing: onsiteShortage },
      ].map(({ phase, required, available, missing }) => required > 0 && (
        <p key={phase} className="grid grid-cols-[1fr_auto] items-center gap-x-3 @md:grid-cols-[8.625rem_1fr_auto]">
          <span className="font-semibold text-foreground">{phase}</span>
          <span className="col-span-2 row-start-2 text-muted-foreground tabular-nums @md:col-span-1 @md:row-start-auto">
            {required} required · {available} available
          </span>
          <span className={cx("col-start-2 row-start-1 text-right font-semibold @md:col-start-3", missing ? "text-red-700 dark:text-red-400" : "text-emerald-700 dark:text-success")}>
            {missing ? `Need ${missing} more` : "Covered"}
          </span>
        </p>
      ))}
      {qualityInspectionEnabled && (
        <p className="text-xs text-muted-foreground">QA mode allows confirmation with fewer crew.</p>
      )}
    </div>
  )

  const hasMatchingGeneratedSignature =
    generatedSignature !== null &&
    generatedSignature === currentPlanSignature

  useEffect(() => {
    if (assignmentReadOnly) return
    if (
      (generatedSignature !== null &&
        currentPlanSignature !== generatedSignature) ||
      (planGenerated && generatedSignature === null)
    ) {
      setGeneratedSignature(null)
      setPlanGenerated(false)
      setPlanInvalidated(true)
      setJobDrafts((prev) => {
        const next = { ...prev }
        for (const job of eventJobs) {
          if (next[job.id]) {
            next[job.id] = {
              ...next[job.id],
              participants: [],
              leadEmail: "",
              participantAccountIds: [],
              leadAccountId: undefined,
            }
          }
        }
        return next
      })
      setOnsiteDraftEmails([])
      setOnsiteLeadDraft("")
      setDraftCrewIds({})
    }
  }, [assignmentReadOnly, currentPlanSignature, eventJobs, generatedSignature, planGenerated])

  const currentDraft = (eventId: string, updatedAt: number) =>
    buildCrewPlanDraftRecord({
      eventId,
      step,
      maxReachedStep,
      startDate,
      deadlineDate,
      jobDrafts,
      onsiteDraftEmails,
      onsiteLeadDraft,
      desiredOnsiteCount,
      planGenerated,
      generatedSignature,
      isEditingConfirmed,
      updatedAt,
      crewIdsByAddress: draftCrewIds,
    })

  const crewNameByEmail = useMemo(() => {
    const lookup = currentAccountLookup()
    const map = new Map<string, string>()
    for (const c of availableCrew) map.set(c.email.toLowerCase(), c.name)
    for (const r of activeRoster) map.set(r.crewEmail.toLowerCase(), r.crewName)
    for (const [email, id] of Object.entries(draftCrewIds)) {
      const acc = lookup.byId.get(id)
      if (acc) map.set(email.toLowerCase(), accountName(acc))
    }
    return map
  }, [activeRoster, availableCrew, draftCrewIds])

  useEffect(() => {
    if (!order || syncedEventId !== order.eventId) return
    if (assignmentReadOnly) return

    const baseStep: StepKey = eventJobs.length === 0 ? 2 : 0
    const evDate = extractManilaDateKey(order.startDateTime) || todayKey
    const computedDeadline = computeProductionDeadlineDateKey(evDate)
    const twoWeekStart = shiftManilaDateKey(computedDeadline, -14)
    const defaultStart =
      twoWeekStart >= earliestStartKey
        ? twoWeekStart
        : earliestStartKey <= computedDeadline
          ? earliestStartKey
          : computedDeadline
    const normalizedDefaultStart =
      defaultStart <= computedDeadline ? defaultStart : computedDeadline

    const hasJobDraftEdits = eventJobs.some((job) => {
      const d = jobDrafts[job.id]
      if (!d) return false
      const storeEst =
        job.estimatedHoursPerUnitOrSet ?? job.spec.estimatedHoursPerUnitOrSet
      const estChanged =
        storeEst === undefined
          ? Boolean(d.estHours.trim())
          : d.estHours !== String(storeEst)
      return (
        estChanged ||
        d.participants.length > 0 ||
        Boolean(d.leadEmail) ||
        d.minCrew !== Math.max(1, job.spec.defaultSharedShiftMinCrew ?? 1)
      )
    })

    if (discarding.current) return
    if (draftVersion.current === undefined) {
      if (!draftWarning.current) {
        draftWarning.current = "Unable to read the saved crew draft. Reopen this event to try again."
        notify(draftWarning.current)
      }
      return
    }
    const hasExistingSaved = draftVersion.current !== null
    const hasChanges =
      hasExistingSaved ||
      isEditingConfirmed ||
      planGenerated ||
      step !== baseStep ||
      maxReachedStep !== baseStep ||
      startDate !== normalizedDefaultStart ||
      onsiteDraftEmails.length > 0 ||
      Boolean(onsiteLeadDraft) ||
      hasJobDraftEdits

    if (!hasChanges) return

    const updatedAt = Math.max(Date.now(), (draftVersion.current ?? 0) + 1)
    const saved = saveCrewPlanDraft(
      currentDraft(order.eventId, updatedAt),
      draftVersion.current,
    )
    if (saved.ok) {
      draftVersion.current = updatedAt
      draftWarning.current = ""
    } else if (draftWarning.current !== saved.error) {
      draftWarning.current = saved.error
      notify(saved.error)
    }
    setHasUnsavedDraft(true)
  }, [
    assignmentReadOnly,
    deadlineDate,
    desiredOnsiteCount,
    draftCrewIds,
    eventJobs,
    generatedSignature,
    isEditingConfirmed,
    jobDrafts,
    maxReachedStep,
    onsiteDraftEmails,
    onsiteLeadDraft,
    order,
    planGenerated,
    startDate,
    step,
    syncedEventId,
    todayKey,
    earliestStartKey,
  ])

  const handleDiscardDraft = async () => {
    if (!order || discarding.current || savingPlan) return
    if (draftVersion.current === undefined) {
      notify("Unable to read the saved crew draft. Reopen this event to try again.")
      return
    }
    discarding.current = true
    try {
      const result = await discardCrewPlanDraft(actor, order.eventId, draftVersion.current, order.crewShortageFlaggedAt)
      if (!result.ok) {
        notify(result.error)
        return
      }
      draftVersion.current = null
      setDraftReviewIssues([])
      setHasUnsavedDraft(false)
      setSyncedEventId(null)
      notify("Discarded unconfirmed crew plan draft.")
    } finally {
      discarding.current = false
    }
  }

  const updateJobDraft = (jobId: string, patch: Partial<JobDraftState>) => {
    setJobDrafts((prev) => {
      const current = prev[jobId] ?? {
        estHours: "",
        basis: "per-unit" as const,
        minCrew: 1,
        participants: [],
        leadEmail: "",
      }
      return { ...prev, [jobId]: { ...current, ...patch } }
    })
  }

  const handleAutoAssignPreview = () => {
    if (!order) return
    const numericDrafts: Record<string, {
      estHours: number | undefined
      basis: EstimateBasis
      minCrew: number
    }> = {}
    for (const job of eventJobs) {
      const d = jobDrafts[job.id]
      const preserveCompleteSet =
        d?.savedCompleteSetTotal !== undefined &&
        d.estHours === d.initialConvertedPerItem
      numericDrafts[job.id] = {
        estHours: preserveCompleteSet
          ? d.savedCompleteSetTotal
          : d?.estHours
            ? Number(d.estHours)
            : undefined,
        basis: preserveCompleteSet ? "complete-set" : "per-unit",
        minCrew: d?.minCrew ?? 1,
      }
    }
    const preview = buildAutoAssignPreview({
      state,
      order,
      jobs: eventJobs,
      jobDrafts: numericDrafts,
      startDate: startDate || eventDateKey || todayKey,
      deadlineDate: deadlineDate || eventDateKey || todayKey,
      availableCrew,
      desiredOnsiteCount: clampOnsiteCrewCount(desiredOnsiteCount, guestStaffing),
      approvedLeaves,
    })

    setJobDrafts((prev) => {
      const next = { ...prev }
      for (const job of eventJobs) {
        const current = next[job.id] ?? {
          estHours: "",
          basis: "per-unit" as const,
          minCrew: 1,
          participants: [],
          leadEmail: "",
        }
        next[job.id] = {
          ...current,
          // The regenerated selection owns the new ID map, never the restored slot IDs.
          participantAccountIds: undefined,
          leadAccountId: undefined,
          participants: preview.jobParticipants[job.id] ?? [],
          leadEmail: preview.jobLeads[job.id] ?? "",
        }
      }
      return next
    })
    setOnsiteDraftEmails(preview.onsiteEmails)
    setOnsiteLeadDraft(preview.onsiteLeadEmail)
    setDraftCrewIds(captureCrewIdsFromPreview(preview, availableCrew))
    setPlanGenerated(true)
    setGeneratedSignature(currentPlanSignature)
    setPlanInvalidated(false)
  }

  const resizeOnsiteSelection = (targetCount: number) => {
    if (!order) return
    // Refresh both phases before an old address can be selected for another person.
    const linked = linkDraftCrew(currentDraft(order.eventId, Date.now()), true)
    const nextCrewIds = { ...linked.crewIdsByAddress }
    // An unresolved legacy address must not acquire its new owner through autofill.
    const unresolved = new Set<string>()
    const reserve = (email: string, id?: number) => {
      if (email && id === undefined) unresolved.add(email.trim().toLowerCase())
    }
    linked.onsiteDraftEmails.forEach((email, i) => reserve(email, linked.onsiteDraftAccountIds?.[i]))
    reserve(linked.onsiteLeadDraft, linked.onsiteLeadAccountId)
    for (const job of Object.values(linked.jobDrafts)) {
      job.participants.forEach((email, i) => reserve(email, job.participantAccountIds?.[i]))
      reserve(job.leadEmail, job.leadAccountId)
    }
    const freeById = new Map<number, (typeof onsiteFreePool)[number]>()
    for (const person of onsiteFreePool) {
      const id = normalizeAccountId(person.id)
      if (id !== null) freeById.set(id, person)
    }
    const selected = new Map<number, string>()
    const add = (id: number) => {
      if (selected.size >= targetCount || selected.has(id)) return
      const email = freeById.get(id)?.email.trim().toLowerCase()
      if (!email || unresolved.has(email) || (nextCrewIds[email] !== undefined && nextCrewIds[email] !== id)) return
      selected.set(id, email)
      nextCrewIds[email] = id
    }
    for (const id of linked.onsiteDraftAccountIds ?? []) {
      if (id !== undefined) add(id)
    }
    for (const id of freeById.keys()) add(id)
    const nextOnsite = [...selected.values()]
    const leadId = linked.onsiteLeadAccountId
    setJobDrafts(linked.jobDrafts)
    setOnsiteDraftEmails(nextOnsite)
    setOnsiteLeadDraft((leadId !== undefined ? selected.get(leadId) : undefined) ?? nextOnsite[0] ?? "")
    setDraftCrewIds(nextCrewIds)
  }

  useEffect(() => {
    if (!order || effectiveConfirmedLock) return
    const clamped = clampOnsiteCrewCount(desiredOnsiteCount, guestStaffing)
    if (clamped === desiredOnsiteCount) return
    setDesiredOnsiteCount(clamped)
    if (!planGenerated) return
    resizeOnsiteSelection(clamped)
  }, [
    order?.eventId,
    guestStaffing.minCrew,
    guestStaffing.maxCrew,
    effectiveConfirmedLock,
  ])

  const handleOnsiteCountChange = (rawCount: number) => {
    if (assignmentReadOnly) return
    const count = clampOnsiteCrewCount(rawCount, guestStaffing)
    if (count === desiredOnsiteCount) return
    setDesiredOnsiteCount(count)
    if (!planGenerated) return
    resizeOnsiteSelection(count)
    notify(`Onsite crew updated to ${count}.`)
  }

  const commitOnsiteCountInput = () => {
    const trimmed = onsiteCountInput.trim()
    if (!/^\d+$/.test(trimmed)) {
      setOnsiteCountInput(String(desiredOnsiteCount))
      return
    }
    const next = clampOnsiteCrewCount(Number(trimmed), guestStaffing)
    handleOnsiteCountChange(next)
    setOnsiteCountInput(String(next))
  }

  const handleResetConfirmedForEdit = () => {
    setIsEditingConfirmed(true)
    setPlanGenerated(false)
    setGeneratedSignature(null)
    setPlanInvalidated(false)
    setJobDrafts((prev) => {
      const next = { ...prev }
      for (const job of eventJobs) {
        if (next[job.id]) {
          next[job.id] = {
            ...next[job.id],
            participants: [],
            leadEmail: "",
            participantAccountIds: [],
            leadAccountId: undefined,
          }
        }
      }
      return next
    })
    setOnsiteDraftEmails([])
    setOnsiteLeadDraft("")
    setDraftCrewIds({})
    setEditResetOpen(false)
    const startStep: StepKey = eventJobs.length === 0 ? 2 : 0
    setStep(startStep)
    setMaxReachedStep(startStep)
  }

  const handleConfirmPlan = async () => {
    if (!order || !canConfirmNow) {
      const msg =
        "Complete a valid production window, labor hours, and crew assignment before confirming."
      setConfirmError(msg)
      notify(msg)
      return
    }
    setConfirmError(null)
    setSavingPlan(true)
    try {
      const res = await confirmEventCrewPlan(
        actor,
        buildCrewPlanConfirmPayload({
          eventId: order.eventId,
          uniqueEventTeamEmails,
          crewIdsByAddress: draftCrewIds,
          onsiteDraftEmails,
          onsiteLeadDraft,
          startDate,
          deadlineDate,
          availableProductionDays: Math.max(1, productionDays),
          eventJobs,
          jobDrafts,
        }),
      )
      if (!res.ok || (res as { savedToStorage?: boolean }).savedToStorage === false) {
        const msg = !res.ok
          ? res.error
          : (res as { persistenceWarning?: string }).persistenceWarning ||
              "Unable to save your changes. Please try again."
        setConfirmError(msg)
        notify(msg)
        return
      }

      const cleared = draftVersion.current !== undefined && clearCrewPlanDraft(order.eventId, draftVersion.current).ok
      if (cleared) draftVersion.current = null
      setDraftReviewIssues([])
      setHasUnsavedDraft(false)
      setConfirmModalOpen(false)
      setConfirmError(null)
      setIsEditingConfirmed(false)
      notify(cleared ? `Saved crew & production plan for ${order.eventTitle}.` : "Plan saved. The local draft could not be cleared.")
    } finally {
      setSavingPlan(false)
    }
  }

  const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const orderKeys: TopTab[] = ["planning", "schedule", "leave"]
    const idx = orderKeys.indexOf(topTab)
    let nextKey: TopTab | undefined
    if (e.key === "ArrowRight") {
      nextKey = orderKeys[(idx + 1) % orderKeys.length]
    } else if (e.key === "ArrowLeft") {
      nextKey = orderKeys[(idx - 1 + orderKeys.length) % orderKeys.length]
    } else if (e.key === "Home") {
      nextKey = orderKeys[0]
    } else if (e.key === "End") {
      nextKey = orderKeys[orderKeys.length - 1]
    }
    if (!nextKey) return
    e.preventDefault()
    setTopTab(nextKey)
    const btn = e.currentTarget.querySelector<HTMLButtonElement>(
      `[data-top-tab="${nextKey}"]`,
    )
    btn?.focus()
  }

  const goToStep = (target: StepKey) => {
    setStep(target)
    setMaxReachedStep((prev) => (target > prev ? target : prev))
  }

  const productionAssigned =
    (qualityInspectionEnabled && productionShortage > 0 && productionFreePool.length === 0) ||
    eventJobs.every((j) => (jobDrafts[j.id]?.participants.length ?? 0) > 0)

  const isStepCompleted = (target: StepKey): boolean => {
    if (eventJobs.length === 0) return target >= 2 && target < step
    if (target === 0) return isWindowValid
    if (target === 1) return isWindowValid && laborSummary.allValid
    if (target === 2) {
      return (
        isWindowValid &&
        laborSummary.allValid &&
        productionAssigned
      )
    }
    return allConfirmedInStore
  }

  const canConfirmNow =
    !deadlineUnavailable &&
    !deadlinePassed &&
    isWindowValid &&
    laborSummary.allValid &&
    planGenerated &&
    hasMatchingGeneratedSignature &&
    (!hasShortage || qualityInspectionEnabled) &&
    (onsiteDraftEmails.length > 0 ||
      (qualityInspectionEnabled && onsiteShortage > 0 && onsiteFreePool.length === 0)) &&
    productionAssigned

  const canOpenConfirmStep =
    canConfirmNow || (allConfirmedInStore && !isEditingConfirmed)

  const stepUnlocked = (target: StepKey): boolean => {
    if (eventJobs.length === 0) {
      if (target < 2) return false
      if (target <= step) return true
      return target <= maxReachedStep
    }
    if (target === step) return true
    if (target < step) return isStepCompleted(target)
    if (target > maxReachedStep) return false
    if (target === 1) return isWindowValid
    if (target === 2) return isWindowValid && laborSummary.allValid
    return canOpenConfirmStep
  }

  const onStepTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const unlockedSteps = STEP_LABELS.map((s) => s.key).filter((k) =>
      stepUnlocked(k),
    )
    if (unlockedSteps.length <= 1) return
    const currentIdx = unlockedSteps.indexOf(step)
    let nextKey: StepKey | undefined
    if (e.key === "ArrowRight") {
      nextKey = unlockedSteps[(currentIdx + 1) % unlockedSteps.length]
    } else if (e.key === "ArrowLeft") {
      nextKey =
        unlockedSteps[
        (currentIdx - 1 + unlockedSteps.length) % unlockedSteps.length
        ]
    } else if (e.key === "Home") {
      nextKey = unlockedSteps[0]
    } else if (e.key === "End") {
      nextKey = unlockedSteps[unlockedSteps.length - 1]
    }
    if (nextKey === undefined) return
    e.preventDefault()
    goToStep(nextKey)
    const btn = e.currentTarget.querySelector<HTMLButtonElement>(
      `[data-step-tab="${nextKey}"]`,
    )
    btn?.focus()
  }

  return (
    <div className="space-y-5">
      {!embedded && (
        <PageHeader
          crumbs={["Warehouse Operations", "Crew & Scheduling"]}
          title="Crew & Scheduling"
          subtitle="Plan event production, review automatic crew assignments, and confirm the schedule."
          actions={
            <button
              type="button"
              className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-border bg-transparent px-4 text-[14px] font-medium text-foreground transition-colors hover:bg-elev focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              aria-haspopup="dialog"
              onClick={() => setCrewAvailabilityOpen(true)}
            >
              <CalendarDays size={16} className="shrink-0" aria-hidden />
              Crew Availability
            </button>
          }
        />
      )}

      {/* Top-level 3 tabs */}
      {!embedded && (
        <div
          role="tablist"
          aria-label="Crew and Scheduling sections"
          onKeyDown={onTabKeyDown}
          className="security-tabs mb-4! bg-panel"
        >
          {([
            { key: "planning", label: "Event Planning" },
            { key: "schedule", label: "Crew Schedule" },
            { key: "leave", label: "Leave Letters" },
          ] as const).map((t) => {
            const active = topTab === t.key
            return (
              <button
                key={t.key}
                data-top-tab={t.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTopTab(t.key)}
                className={cx(
                  "security-tab inline-flex items-center gap-2",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground hover:bg-elev hover:text-foreground",
                )}
              >
                <span>{t.label}</span>
                {t.key === "leave" && pendingLeaveCount > 0 && (
                  <Badge tone="warning">{pendingLeaveCount}</Badge>
                )}
              </button>
            )
          })}
        </div>
      )}

      {embedded ? (
        !order ? (
          <Card className="p-8 text-center">
            <p className="text-sm font-semibold text-foreground">
              Event not found
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Select an event from the Events directory to view its crew and schedule.
            </p>
          </Card>
        ) : (() => {
          const prodCrew = new Set<string>()
          for (const j of eventJobs) {
            for (const em of j.participantEmails ?? j.assignedCrewEmails ?? []) {
              if (em) prodCrew.add(em.trim().toLowerCase())
            }
            if (j.productionLeadEmail) {
              prodCrew.add(j.productionLeadEmail.trim().toLowerCase())
            }
          }
          const onsiteRoster: { crewEmail: string; crewName: string }[] = []
          const seenOnsite = new Set<string>()
          for (const r of activeRoster) {
            const em = r.crewEmail.trim().toLowerCase()
            if (!em || seenOnsite.has(em)) continue
            if (!isOnsiteWorker(order, r.crewEmail)) continue
            seenOnsite.add(em)
            onsiteRoster.push({
              crewEmail: r.crewEmail,
              crewName: r.crewName || crewNameByEmail.get(em) || r.crewEmail,
            })
          }
          if (order.teamLeadEmail) {
            const leadEm = order.teamLeadEmail.trim().toLowerCase()
            if (leadEm && !seenOnsite.has(leadEm)) {
              seenOnsite.add(leadEm)
              onsiteRoster.push({
                crewEmail: order.teamLeadEmail,
                crewName:
                  order.teamLeadName ||
                  crewNameByEmail.get(leadEm) ||
                  order.teamLeadEmail,
              })
            }
          }
          const onsiteSet = seenOnsite
          const allAssignedEmails = Array.from(new Set([...prodCrew, ...onsiteSet]))
          const deliveryRecords = (state.crewNotificationDeliveries ?? []).filter(
            (d) => d.eventId === order.eventId && Boolean(d.deliveredAt?.trim()),
          )
          const deliverySet = new Set(
            deliveryRecords.map((d) => d.crewEmail.toLowerCase()),
          )
          const hasAnyCrewData =
            onsiteRoster.length > 0 ||
            activeRoster.length > 0 ||
            Boolean(order.teamLeadEmail) ||
            eventJobs.some(
              (j) =>
                Boolean(j.productionWindow?.startDate) ||
                (j.participantEmails?.length ?? j.assignedCrewEmails.length) > 0,
            )

          return (
            <div className="dashboard-surfaces space-y-4">
              {!hasAnyCrewData ? (
                <Card className="p-8 text-center">
                  <p className="text-sm font-semibold text-foreground">
                    No crew or schedule configured for this event yet
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Production windows, crew assignments, and confirmations are managed in the dedicated Crew &amp; Scheduling module.
                  </p>
                </Card>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <Card className="p-5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          Onsite Crew &amp; Team Lead
                        </h3>
                        <Badge tone="neutral">
                          {onsiteRoster.length} on roster
                        </Badge>
                      </div>
                      <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                        <div className="rounded-lg border border-line bg-elev/40 p-3">
                          <p className="text-muted-foreground">Event date</p>
                          <p className="mt-0.5 font-medium text-foreground">
                            {formatManilaShortDate(eventDateKey)}
                          </p>
                        </div>
                        <div className="rounded-lg border border-line bg-elev/40 p-3">
                          <p className="text-muted-foreground">Event Team Lead</p>
                          <p className="mt-0.5 font-medium text-foreground">
                            {order.teamLeadName ||
                              (order.teamLeadEmail
                                ? crewNameByEmail.get(
                                  order.teamLeadEmail.toLowerCase(),
                                ) ?? order.teamLeadEmail
                                : "Not assigned")}
                          </p>
                        </div>
                      </div>
                      {onsiteRoster.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          No onsite roster members assigned.
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {onsiteRoster.map((member) => (
                            <span
                              key={member.crewEmail}
                              className="inline-flex items-center gap-1.5 rounded-full border border-line bg-elev/50 px-2.5 py-1 text-xs text-foreground"
                            >
                              {member.crewName || member.crewEmail}
                              {order.teamLeadEmail?.toLowerCase() ===
                                member.crewEmail.toLowerCase() && (
                                  <span className="text-[10px] font-semibold text-muted-foreground">
                                    · Lead
                                  </span>
                                )}
                            </span>
                          ))}
                        </div>
                      )}
                    </Card>

                    <Card className="p-5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          Production Assignments
                        </h3>
                        <Badge tone="neutral">
                          {eventJobs.length}{" "}
                          {eventJobs.length === 1 ? "asset" : "assets"}
                        </Badge>
                      </div>
                      {eventJobs.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          No custom production assets for this event.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {eventJobs.map((job) => {
                            const crewEmails =
                              job.participantEmails ?? job.assignedCrewEmails ?? []
                            const win = job.productionWindow
                            const thumb =
                              job.verifiedPhotoUrl ||
                              job.spec.referenceImages?.[0] ||
                              ""
                            return (
                              <div
                                key={job.id}
                                className="rounded-lg border border-line bg-elev/30 p-3 text-xs space-y-1.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex min-w-0 items-center gap-2">
                                    {thumb ? (
                                      <img
                                        src={thumb}
                                        alt={job.spec.name}
                                        className="size-5 shrink-0 rounded border border-line bg-elev object-cover"
                                      />
                                    ) : (
                                      <div
                                        aria-hidden="true"
                                        className="grid size-5 shrink-0 place-items-center rounded border border-line bg-elev text-muted-foreground"
                                      >
                                        <ImageIcon className="size-3" />
                                      </div>
                                    )}
                                    <span className="min-w-0 break-words font-semibold text-foreground">
                                      {job.spec.name}
                                    </span>
                                  </div>
                                  <Badge
                                    tone={win?.confirmed ? "success" : "neutral"}
                                  >
                                    {win?.confirmed
                                      ? "Confirmed"
                                      : win?.startDate
                                        ? "Planned"
                                        : "Unscheduled"}
                                  </Badge>
                                </div>
                                <p className="text-muted-foreground">
                                  {win?.startDate && win?.deadlineDate
                                    ? `${formatManilaShortDate(win.startDate)} – ${formatManilaShortDate(win.deadlineDate)}`
                                    : "Production window not set"}
                                  {" · "}
                                  {crewEmails.length > 0
                                    ? crewEmails
                                      .map(
                                        (e) =>
                                          crewNameByEmail.get(e.toLowerCase()) ??
                                          e,
                                      )
                                      .join(", ")
                                    : "No crew assigned"}
                                </p>
                                {(job.productionLeadName ||
                                  job.productionLeadEmail) && (
                                    <p className="text-muted-foreground">
                                      Reporter:{" "}
                                      <span className="font-medium text-foreground">
                                        {job.productionLeadName ||
                                          job.productionLeadEmail}
                                      </span>
                                    </p>
                                  )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </Card>
                  </div>

                  <Card className="overflow-hidden">
                    <div className="border-b border-line bg-elev/40 px-4 py-2.5">
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Crew notifications
                      </h3>
                    </div>
                    {allAssignedEmails.length === 0 ? (
                      <p className="px-4 py-3 text-xs text-muted-foreground">
                        No production or onsite crew assigned yet.
                      </p>
                    ) : (() => {
                      const isEmailNotified = (em: string) =>
                        deliverySet.has(em) ||
                        isCrewPlanConfirmedForEmail(state, order, em)
                      const widestStatusLabel = allAssignedEmails.some(
                        (em) => !isEmailNotified(em),
                      )
                        ? "Delivery status unavailable"
                        : "Notified"
                      return (
                        <div className="overflow-x-auto">
                          <table className="w-full border-collapse text-left text-xs">
                            <thead>
                              <tr className="border-b border-line bg-elev/20 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                                <th className="px-4 py-2">Name</th>
                                <th className="px-4 py-2 text-left">Role</th>
                                <th className="px-4 py-2 text-right">
                                  <span className="inline-grid place-items-center">
                                    <span className="col-start-1 row-start-1">
                                      Status
                                    </span>
                                    <span
                                      aria-hidden
                                      className="invisible col-start-1 row-start-1 h-0 overflow-hidden normal-case tracking-normal"
                                    >
                                      <Badge tone="neutral">
                                        {widestStatusLabel}
                                      </Badge>
                                    </span>
                                  </span>
                                </th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-line">
                              {allAssignedEmails.map((em) => {
                                const isProd = prodCrew.has(em)
                                const isOnsite = onsiteSet.has(em)
                                const roleLabel =
                                  isProd && isOnsite
                                    ? "Production & Onsite"
                                    : isProd
                                      ? "Production"
                                      : "Onsite"
                                const isNotified = isEmailNotified(em)
                                return (
                                  <tr key={em}>
                                    <td className="px-4 py-2.5 font-medium text-foreground">
                                      {crewNameByEmail.get(em) ?? em}
                                    </td>
                                    <td className="px-4 py-2.5 text-left text-muted-foreground">
                                      {roleLabel}
                                    </td>
                                    <td className="px-4 py-2.5 text-right">
                                      <Badge
                                        tone={isNotified ? "success" : "neutral"}
                                      >
                                        {isNotified
                                          ? "Notified"
                                          : "Delivery status unavailable"}
                                      </Badge>
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      )
                    })()}
                  </Card>
                </>
              )}
            </div>
          )
        })()
      ) : topTab === "schedule" && !embedded ? (
        <CrewScheduleTab
          state={state}
          availableCrew={availableCrew}
          actor={actor}
        />
      ) : topTab === "leave" && !embedded ? (
        <LeaveLettersTab
          state={state}
          actor={actor}
          leaveLetters={leaveLetters}
          availableCrew={availableCrew}
        />
      ) : (
        <div
          className={cx(
            "dashboard-surfaces grid w-full grid-cols-1 items-start gap-4",
            !embedded && "lg:grid-cols-[425px_minmax(0,1fr)]",
          )}
        >
          {/* Left Incoming Events Panel (standalone only) */}
          {!embedded && (
            <div className="min-w-0 lg:sticky lg:top-[85px]">
              <Card className="flex min-w-0 flex-col overflow-hidden p-4 lg:max-h-[calc(100dvh-100px)]">
                <div className="shrink-0">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-semibold text-foreground">
                      Incoming events
                    </h2>
                    <span className="grid h-7 min-w-7 place-items-center rounded-md bg-elev px-2 text-xs font-medium tabular-nums text-muted-foreground">
                      {filteredEvents.length}
                    </span>
                  </div>

                  <div className="mt-3 flex items-center gap-2">
                    <div className="relative min-w-0 flex-1">
                      <Search
                        size={14}
                        className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        value={eventSearch}
                        onChange={(e) => setEventSearch(e.target.value)}
                        placeholder="Search events"
                        aria-label="Search events"
                        className="pl-8"
                      />
                    </div>

                    <Popover.Root
                      open={filterMenuOpen}
                      modal={false}
                      onOpenChange={setFilterMenuOpen}
                    >
                      <Popover.Trigger
                        aria-label="Filter events by status"
                        aria-expanded={filterMenuOpen}
                        className={cx(
                          "relative grid size-10 shrink-0 place-items-center rounded-md border bg-field text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                          filterMenuOpen || eventStatusFilter !== "all"
                            ? "border-ring text-foreground"
                            : "border-line",
                        )}
                      >
                        <SlidersHorizontal size={15} />
                        {eventStatusFilter !== "all" && (
                          <span
                            aria-hidden
                            className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-foreground"
                          />
                        )}
                      </Popover.Trigger>
                      <Popover.Portal container={overlayContainer}>
                        <Popover.Positioner
                          align="end"
                          sideOffset={6}
                          collisionPadding={8}
                          className="z-[100]"
                        >
                          <Popover.Popup
                            className={cx(
                              dropdownSurface,
                              "w-56 space-y-0.5 p-1.5 outline-none",
                            )}
                          >
                            {([
                              { value: "all", label: "All" },
                              { value: "Received", label: "Received" },
                              { value: "Planned", label: "Crew generated" },
                              { value: "Confirmed", label: "Confirmed" },
                              { value: "Crew shortage", label: "Crew shortage" },
                            ] as const).map((opt) => {
                              const selected = eventStatusFilter === opt.value
                              const count = eventFilterCounts[opt.value]
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() => {
                                    setEventStatusFilter(opt.value)
                                    setFilterMenuOpen(false)
                                  }}
                                  className={cx(
                                    "flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm outline-none transition-colors hover:bg-fg/10 focus-visible:bg-fg/10",
                                    selected
                                      ? "bg-elev font-medium text-foreground"
                                      : "text-foreground/90",
                                  )}
                                >
                                  <span>{opt.label}</span>
                                  <span className="flex items-center gap-2 text-xs tabular-nums text-muted-foreground">
                                    <span>{count}</span>
                                    <Check
                                      size={14}
                                      className={cx(
                                        selected
                                          ? "text-foreground opacity-100"
                                          : "opacity-0",
                                      )}
                                      aria-hidden
                                    />
                                  </span>
                                </button>
                              )
                            })}
                          </Popover.Popup>
                        </Popover.Positioner>
                      </Popover.Portal>
                    </Popover.Root>
                  </div>

                  {eventStatusFilter !== "all" && (
                    <div className="mt-2 flex">
                      <button
                        type="button"
                        aria-label={`Clear ${eventStatusFilter === "Planned"
                          ? "Crew generated"
                          : eventStatusFilter
                          } filter`}
                        onClick={() => setEventStatusFilter("all")}
                        className="inline-flex items-center gap-1.5 rounded-full border border-line bg-elev px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-card"
                      >
                        <span>
                          {eventStatusFilter === "Planned"
                            ? "Crew generated"
                            : eventStatusFilter}
                        </span>
                        <X size={12} aria-hidden />
                      </button>
                    </div>
                  )}
                </div>

                <div className="relative mt-3 flex min-h-0 flex-col">
                  <div
                    ref={incomingScrollRef}
                    onScroll={handleIncomingListScroll}
                    className="incoming-events-scroll min-h-0 max-h-[420px] space-y-1.5 overflow-y-auto"
                  >
                  {filteredEvents.length === 0 ? (
                    <div className="space-y-2 p-5 text-center text-xs text-muted-foreground">
                      <p>No events match your filter.</p>
                      <Button
                        variant="outline"
                        className="h-8 px-3 text-xs"
                        onClick={() => {
                          setEventSearch("")
                          setEventStatusFilter("all")
                        }}
                      >
                        Clear filter
                      </Button>
                    </div>
                  ) : (
                    filteredEvents.map((ev) => {
                      const evJobs = state.fabricationJobs.filter(
                        (j) => j.eventId === ev.eventId,
                      )
                      const status = getEventPlanningStatus(ev, evJobs)
                      const statusLabel =
                        status === "Planned" ? "Crew generated" : status
                      const reachedStep =
                        order?.eventId === ev.eventId
                          ? maxReachedStep
                          : (getCrewPlanDraft(ev.eventId)?.maxReachedStep ?? 0)
                      const hideReceived =
                        status === "Received" && evJobs.length > 0 && reachedStep >= 1
                      const tile = formatManilaDateTile(
                        extractManilaDateKey(ev.startDateTime),
                      )
                      const selected = order?.eventId === ev.eventId
                      return (
                        <button
                          key={ev.eventId}
                          type="button"
                          onClick={() => setSelectedEventId(ev.eventId)}
                          className={cx(
                            "flex w-full items-start gap-3 rounded-xl border p-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                            selected
                              ? "border-ring/50 bg-elev/80"
                              : "border-transparent hover:bg-elev/50",
                          )}
                        >
                          <div className="flex w-11 shrink-0 flex-col items-center rounded-lg border border-line bg-elev/70 py-1.5 text-center">
                            <span className="text-sm font-semibold leading-tight tabular-nums text-foreground">
                              {tile.day}
                            </span>
                            <span className="text-[10px] font-medium text-muted-foreground">
                              {tile.month}
                            </span>
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <p className="truncate text-sm font-semibold text-foreground">
                              {ev.eventTitle}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              {ev.venue}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              {!hideReceived && (
                                <Badge
                                  tone={
                                    status === "Confirmed"
                                      ? "success"
                                      : status === "Planned"
                                        ? "warning"
                                        : "neutral"
                                  }
                                >
                                  {statusLabel}
                                </Badge>
                              )}
                              {ev.crewShortageFlaggedAt && (ev.eventId !== order?.eventId || !planGenerated || hasShortage) && <Badge tone="danger">Shortage flagged</Badge>}
                              <span className="text-[11px] text-muted-foreground">
                                {evJobs.length} custom{" "}
                                {evJobs.length === 1 ? "asset" : "assets"}
                              </span>
                            </div>
                          </div>
                        </button>
                      )
                    })
                  )}
                  </div>
                  <ScrollIndicator thumb={incomingThumb} visible={incomingScrollbarVisible} className="absolute z-10" />
                </div>

                <div className="mt-3 shrink-0 border-t border-line pt-3 text-xs text-muted-foreground">
                  Events are sent from the Event Manager.
                </div>
              </Card>
            </div>
          )}

          {/* Right Event Workspace */}
          {!order ? (
            <Card className="min-w-0 p-8 text-center text-sm text-muted-foreground">
              Select an event to plan production and crew schedules.
            </Card>
          ) : (
            <div key={order.eventId} className="min-w-0 space-y-4">
              {/* Event Details Header Card */}
              <Card className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Event details
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-2.5">
                      <h2 className="text-xl font-semibold text-foreground">
                        {order.eventTitle}
                      </h2>
                      {!(
                        planningStatus === "Received" &&
                        eventJobs.length > 0 &&
                        maxReachedStep >= 1
                      ) && (
                        <Badge
                          tone={
                            planningStatus === "Confirmed"
                              ? "success"
                              : planningStatus === "Planned"
                                ? "warning"
                                : "neutral"
                          }
                        >
                          {planningStatus === "Planned"
                            ? "Crew generated"
                            : planningStatus}
                        </Badge>
                      )}
                      {shortageFlagged && (!planGenerated || hasShortage) && <Badge tone="danger">Shortage flagged</Badge>}
                    </div>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      {order.venue}
                    </p>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4 sm:grid-cols-5">
                  <div>
                    <p className="text-[11px] text-muted-foreground">
                      Event date
                    </p>
                    <p className="mt-0.5 text-sm font-medium text-foreground">
                      {formatManilaShortDate(eventDateKey, true)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-muted-foreground">Guests</p>
                    <p className="mt-0.5 text-sm font-medium tabular-nums text-foreground">
                      {order.pax}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-muted-foreground">
                      Received
                    </p>
                    <p className="mt-0.5 text-sm font-medium text-foreground">
                      {receivedDateKey
                        ? formatManilaMonthDay(receivedDateKey)
                        : "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-muted-foreground">
                      Customized assets
                    </p>
                    <p className="mt-0.5 text-sm font-medium tabular-nums text-foreground">
                      {eventJobs.length}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-muted-foreground">
                      Deadline
                    </p>
                    <p className="mt-0.5 text-sm font-medium text-foreground">
                      {eventJobs.length === 0
                        ? "No fabrication"
                        : deadlineDate
                          ? formatManilaMonthDay(deadlineDate)
                          : "Not set"}
                    </p>
                  </div>
                </div>

                {eventJobs.length > 0 && deadlineDate && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock3 size={14} className="shrink-0" />
                      {daysToDeadline > 0
                        ? `${daysToDeadline} ${daysToDeadline === 1 ? "day" : "days"
                        } to production deadline`
                        : daysToDeadline === 0
                          ? "Deadline is today"
                          : "Deadline passed"}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span>Event date minus 2 days</span>
                      <Tooltip content="Deadline = event date minus 2 days so quality assurance can happen before dispatch.">
                        <span className="inline-flex items-center">
                          <Info size={13} />
                        </span>
                      </Tooltip>
                    </span>
                  </div>
                )}
              </Card>

              <OnsiteLeaveOverlapAlert overlaps={onsiteLeaveOverlaps} />

              {/* Restored Draft Review Warnings */}
              {draftReviewIssues.length > 0 && (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 not-dark:text-amber-900"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="font-semibold text-amber-300 not-dark:text-amber-900">
                      Restored draft needs review before confirming
                    </p>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {draftReviewIssues.map((issue) => (
                        <li key={issue}>{issue}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {/* Stepper Card */}
              <Card className="overflow-hidden">
                <div
                  role="tablist"
                  aria-label="Event planning steps"
                  onKeyDown={onStepTabKeyDown}
                  className="grid grid-cols-2 border-b border-line sm:grid-cols-4"
                >
                  {STEP_LABELS.map((s, idx) => {
                    const active = step === s.key
                    const unlocked = stepUnlocked(s.key)
                    const notApplicable =
                      eventJobs.length === 0 && (s.key === 0 || s.key === 1)
                    const complete =
                      !notApplicable &&
                      ((s.key === 0 && isWindowValid && maxReachedStep >= 1) ||
                        (s.key === 1 &&
                          isWindowValid &&
                          laborSummary.allValid &&
                          maxReachedStep >= 2) ||
                        (s.key === 2 &&
                          (allConfirmedInStore ||
                            (maxReachedStep >= 3 && canConfirmNow))) ||
                        (s.key === 3 && allConfirmedInStore))

                    return (
                      <button
                        key={s.key}
                        data-step-tab={s.key}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        disabled={!unlocked && !active}
                        onClick={() => unlocked && goToStep(s.key)}
                        className={cx(
                          "relative flex min-h-[56px] items-center justify-center gap-2.5 px-3 py-4 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-45",
                          unlocked && "cursor-pointer",
                          active
                            ? "text-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <span
                          className={cx(
                            "grid size-6 shrink-0 place-items-center rounded-full border text-[11px]",
                            complete
                              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-500"
                              : active
                                ? "border-foreground text-foreground"
                                : "border-line text-muted-foreground",
                          )}
                        >
                          {complete ? <Check size={12} /> : idx + 1}
                        </span>
                        <span className="truncate">{s.label}</span>
                        {active && (
                          <span
                            aria-hidden
                            className="absolute inset-x-0 bottom-0 h-0.5 bg-foreground"
                          />
                        )}
                      </button>
                    )
                  })}
                </div>

                <div className="p-5">
                  {/* STEP 0: PRODUCTION WINDOW */}
                  {step === 0 && (
                    <div className="space-y-5">
                      {eventJobs.length === 0 ? (
                        <div className="space-y-4 rounded-xl border border-line bg-elev/40 p-5">
                          <div className="space-y-1">
                            <h3 className="text-base font-semibold text-foreground">
                              No custom fabrication required
                            </h3>
                            <p className="text-sm text-muted-foreground">
                              This event has no custom fabrication assets.
                              Continue directly to onsite staffing and dispatch
                              scheduling.
                            </p>
                          </div>
                          <Button variant="solid" onClick={() => goToStep(2)}>
                            Continue to onsite staffing
                            <ArrowRight size={15} />
                          </Button>
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <h3 className="text-base font-semibold text-foreground">
                                Set the production window
                              </h3>
                              {!qualityInspectionEnabled && (
                                <p className="mt-0.5 text-sm text-muted-foreground">
                                  Production must finish two days before the event for quality assurance.
                                </p>
                              )}
                            </div>
                          </div>

                          {deadlineUnavailable && (
                            <div
                              role="alert"
                              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-400"
                            >
                              No production window left before the deadline.
                            </div>
                          )}

                          {operationalReadiness &&
                            operationalReadiness.warnings.length > 0 && (
                              <div
                                role="status"
                                className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200"
                              >
                                <div className="flex items-center gap-2 font-semibold">
                                  <AlertTriangle size={14} className="shrink-0" />
                                  <span>Warehouse scheduling warnings (non-blocking)</span>
                                </div>
                                <ul className="list-disc space-y-0.5 pl-5">
                                  {operationalReadiness.warnings.map((w) => (
                                    <li key={w.kind}>{w.message}</li>
                                  ))}
                                </ul>
                              </div>
                            )}

                          {assignmentReadOnly && (
                            <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                              <Lock size={14} className="shrink-0" />
                              {effectiveProductionStarted
                                ? "Production work has started; window and labor estimates are locked."
                                : effectiveConfirmedLock
                                  ? "This production window is locked after confirmation. Use Edit assignment on Confirm to reset the assignment."
                                  : "Production deadline has passed; window is locked."}
                            </div>
                          )}

                          <div className="grid grid-cols-1 divide-y divide-line overflow-hidden rounded-xl border border-line bg-elev/30 md:grid-cols-3 md:divide-x md:divide-y-0">
                            <div className="min-w-0 space-y-1.5 p-4">
                              <label
                                htmlFor="prod-start-date"
                                className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
                              >
                                {(assignmentReadOnly || deadlineUnavailable) && (
                                  <Lock
                                    className="size-3.5 shrink-0"
                                    aria-hidden="true"
                                  />
                                )}
                                <span>Production start date</span>
                              </label>
                              <DatePicker
                                id="prod-start-date"
                                value={startDate}
                                min={
                                  effectiveConfirmedLock
                                    ? undefined
                                    : earliestStartKey
                                }
                                max={deadlineDate || undefined}
                                disabled={
                                  assignmentReadOnly || deadlineUnavailable
                                }
                                onChange={(val) => setStartDate(val)}
                              />
                              {!effectiveConfirmedLock && (
                                <p className="text-[11px] text-muted-foreground">
                                  Earliest start date is {qualityInspectionEnabled ? "today" : "tomorrow"}.
                                  Choose a date through the production deadline.
                                </p>
                              )}
                            </div>

                            <div className="min-w-0 space-y-1.5 p-4">
                              <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                                <Lock
                                  className="size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>Read-only deadline</span>
                              </p>
                              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                <span className="text-sm font-semibold text-foreground">
                                  {formatManilaShortDate(deadlineDate, true)}
                                </span>
                                <span className="shrink-0 rounded border border-line bg-fg/[0.06] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                                  Locked
                                </span>
                              </div>
                              <p className="text-[11px] text-muted-foreground">
                                Event date: {formatManilaMonthDay(eventDateKey)}
                              </p>
                            </div>

                            <div className="min-w-0 space-y-1.5 p-4">
                              <p className="text-xs font-medium text-muted-foreground">
                                Production days
                              </p>
                              <p className="pt-0.5 text-sm font-semibold tabular-nums text-foreground">
                                {productionDays}{" "}
                                {productionDays === 1 ? "day" : "days"}
                              </p>
                            </div>
                          </div>

                          {!isWindowValid && (
                            <p className="text-xs text-rose-400">
                              Select a valid start date on or before the
                              production deadline.
                            </p>
                          )}

                          <div className="flex justify-end border-t border-line pt-4">
                            <Button
                              variant="solid"
                              disabled={!isWindowValid}
                              onClick={() => goToStep(1)}
                            >
                              Continue to labor hours
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {/* STEP 1: LABOR HOURS */}
                  {step === 1 && (
                    <div className="space-y-5">
                      {eventJobs.length === 0 ? (
                        <div className="space-y-3 rounded-xl border border-line bg-elev/40 p-5">
                          <p className="text-sm text-muted-foreground">
                            No custom fabrication assets for this event.
                          </p>
                          <Button variant="solid" onClick={() => goToStep(2)}>
                            Continue to onsite staffing
                          </Button>
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <h3 className="text-base font-semibold text-foreground">
                                Estimated labor hours
                              </h3>
                              <p className="mt-0.5 text-sm text-muted-foreground">
                                Enter estimated hours one crew member needs to
                                make one item, and minimum people needed at once
                                (at least 1).
                              </p>
                            </div>
                            <Tooltip content="Total hours = quantity × est. hours per item. Recommended crew = max(ceil(total hours / (8h × production days)), people at once).">
                              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                                <Info size={14} />
                                Formula
                              </span>
                            </Tooltip>
                          </div>

                          {assignmentReadOnly && !effectiveProductionStarted && (
                            <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                              <Lock size={14} className="shrink-0" />
                              {effectiveConfirmedLock
                                ? "Labor hours are locked after confirmation. Use Edit assignment on Confirm to reset the assignment."
                                : "Production deadline has passed; labor estimates are read-only."}
                            </div>
                          )}

                          <div className="overflow-x-auto rounded-xl border border-line">
                            <table className="w-full min-w-[620px] border-collapse text-left text-sm">
                              <thead>
                                <tr className="border-b border-line bg-elev/40 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                                  <th className="px-4 py-2.5">
                                    Customized asset
                                  </th>
                                  <th className="px-3 py-2.5">Quantity</th>
                                  <th className="px-3 py-2.5">
                                    Est. hours per item
                                  </th>
                                  <th className="px-3 py-2.5">
                                    Min. crew per item
                                  </th>
                                  <th className="px-4 py-2.5 text-right">
                                    Total hours
                                  </th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-line">
                                {eventJobs.map((job) => {
                                  const draft = jobDrafts[job.id] ?? {
                                    estHours: "",
                                    basis: "per-unit" as const,
                                    minCrew: 1,
                                    participants: [],
                                    leadEmail: "",
                                  }
                                  const calc = laborSummary.perJob[job.id] ?? {
                                    totalHours: 0,
                                    neededCrew: 1,
                                    validHours: false,
                                  }
                                  const thumb = job.spec.referenceImages[0]
                                  return (
                                    <tr key={job.id}>
                                      <td className="px-4 py-3">
                                        <div className="flex items-center gap-3">
                                          {thumb ? (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setReferenceJobId(job.id)
                                              }
                                              aria-label={`View ${job.spec.referenceImages.length} reference images for ${job.spec.name}`}
                                              className="relative shrink-0 overflow-hidden rounded-lg border border-line transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                            >
                                              <img
                                                src={thumb}
                                                alt={job.spec.name}
                                                className="size-11 object-cover"
                                              />
                                              {job.spec.referenceImages.length >
                                                1 && (
                                                  <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 px-1 text-[10px] font-semibold tabular-nums text-white">
                                                    {
                                                      job.spec.referenceImages
                                                        .length
                                                    }
                                                  </span>
                                                )}
                                            </button>
                                          ) : (
                                            <div className="grid size-11 shrink-0 place-items-center rounded-lg border border-line bg-elev text-[10px] text-muted-foreground">
                                              No img
                                            </div>
                                          )}
                                          <div className="min-w-0">
                                            <p className="font-medium text-foreground">
                                              {job.spec.name}
                                            </p>
                                            <p className="text-xs text-muted-foreground">
                                              References (
                                              {job.spec.referenceImages.length})
                                            </p>
                                            <p className="mt-0.5 text-xs text-muted-foreground">
                                              Needs {calc.neededCrew} crew (
                                              {calc.neededCrew === 1
                                                ? "Individual"
                                                : "Group"}
                                              )
                                            </p>
                                          </div>
                                        </div>
                                      </td>
                                      <td className="px-3 py-3 tabular-nums text-foreground">
                                        {job.spec.requestedQty}{" "}
                                        {job.spec.requestedQty === 1
                                          ? "item"
                                          : "items"}
                                      </td>
                                      <td className="px-3 py-3 align-middle">
                                        <div className="w-24">
                                          <Input
                                            type="number"
                                            min="0.25"
                                            max="500"
                                            step="any"
                                            disabled={assignmentReadOnly}
                                            placeholder="Hours"
                                            aria-label={`Estimated hours per item for ${job.spec.name}`}
                                            value={draft.estHours}
                                            onChange={(e) =>
                                              updateJobDraft(job.id, {
                                                estHours: e.target.value,
                                              })
                                            }
                                            className="h-9 w-24 tabular-nums"
                                          />
                                        </div>
                                      </td>
                                      <td className="px-3 py-3">
                                        <div className="inline-flex items-center gap-1 rounded-md border border-line bg-elev px-1 py-0.5">
                                          <button
                                            type="button"
                                            disabled={
                                              assignmentReadOnly ||
                                              draft.minCrew <= 1
                                            }
                                            aria-label={`Decrease people at once for ${job.spec.name}`}
                                            onClick={() =>
                                              updateJobDraft(job.id, {
                                                minCrew: Math.max(
                                                  1,
                                                  draft.minCrew - 1,
                                                ),
                                              })
                                            }
                                            className="grid size-7 place-items-center rounded text-foreground hover:bg-card disabled:opacity-40"
                                          >
                                            −
                                          </button>
                                          <span className="w-6 text-center text-xs font-medium tabular-nums">
                                            {draft.minCrew}
                                          </span>
                                          <button
                                            type="button"
                                            disabled={
                                              assignmentReadOnly ||
                                              draft.minCrew >=
                                              Math.max(
                                                1,
                                                availableCrew.length,
                                              )
                                            }
                                            aria-label={`Increase people at once for ${job.spec.name}`}
                                            onClick={() =>
                                              updateJobDraft(job.id, {
                                                minCrew: Math.min(
                                                  Math.max(
                                                    1,
                                                    availableCrew.length,
                                                  ),
                                                  draft.minCrew + 1,
                                                ),
                                              })
                                            }
                                            className="grid size-7 place-items-center rounded text-foreground hover:bg-card disabled:opacity-40"
                                          >
                                            +
                                          </button>
                                        </div>
                                      </td>
                                      <td className="px-4 py-3 text-right font-medium tabular-nums text-foreground">
                                        {calc.validHours
                                          ? `${calc.totalHours}h`
                                          : "—"}
                                      </td>
                                    </tr>
                                  )
                                })}
                              </tbody>
                            </table>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-elev/40 px-4 py-3">
                            <div className="text-sm">
                              <span className="text-muted-foreground">
                                Total estimated labor:{" "}
                              </span>
                              <strong className="font-semibold tabular-nums text-foreground">
                                {laborSummary.totalHours} hours
                              </strong>
                            </div>
                            <div className="text-xs text-muted-foreground">
                              Combined window recommendation:{" "}
                              <strong className="text-foreground">
                                {laborSummary.recommendedProductionCrew}{" "}
                                production crew
                              </strong>
                            </div>
                          </div>

                          {laborSummary.hasNonPositiveInput && (
                            <p className="text-xs text-rose-400">
                              Enter positive estimated labor hours for every
                              customized asset to continue.
                            </p>
                          )}

                          <div className="flex items-center justify-between border-t border-line pt-4">
                            <Button
                              variant="outline"
                              onClick={() => goToStep(0)}
                            >
                              Back
                            </Button>
                            <Button
                              variant="solid"
                              disabled={
                                !isWindowValid || !laborSummary.allValid
                              }
                              onClick={() => goToStep(2)}
                            >
                              Continue to crew assignment
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {/* STEP 2: CREW ASSIGNMENT */}
                  {step === 2 && (
                    <div className="space-y-5">
                      {!planGenerated ? (
                        <div className="space-y-3">
                          <div>
                            <h3 className="text-base font-semibold text-foreground">
                              Automatic crew assignment
                            </h3>
                            <p className="mt-0.5 text-sm text-muted-foreground">
                              Generate a crew for this production window.
                            </p>
                          </div>

                          <div className="rounded-xl border border-line bg-elev/40 p-4">
                            <p className="text-xs text-muted-foreground">
                              Event team
                            </p>
                            <p className="mt-1 text-lg font-semibold text-foreground">
                              Not generated yet
                            </p>
                          </div>

                          {deadlineUnavailable && (
                            <div
                              role="alert"
                              className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300"
                            >
                              No production window left before the deadline.
                            </div>
                          )}

                          {planInvalidated && (
                            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                              Production dates or labor estimates changed —
                              click Generate crew to rebuild the assignment
                              plan.
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-elev/40 p-4">
                            <div className="flex items-center gap-3">
                              <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-line bg-card text-foreground">
                                <Sparkles size={16} />
                              </span>
                              <div>
                                <p className="text-sm font-medium text-foreground">
                                  Generate crew for {order.eventTitle}
                                </p>
                                <p className="mt-0.5 text-xs text-muted-foreground">
                                  {eventJobs.length > 0
                                    ? laborSummary.allValid
                                      ? `${laborSummary.recommendedProductionCrew} production crew recommended`
                                      : "Set the production window and labor hours to continue."
                                    : `Onsite guideline: ${guestStaffing.rangeLabel} (${order.pax} guests)`}
                                </p>
                                {(!isWindowValid ||
                                  !laborSummary.allValid ||
                                  effectiveConfirmedLock) && (
                                    <p className="mt-1 text-[11px] text-muted-foreground">
                                      {effectiveConfirmedLock
                                        ? "This assignment is locked."
                                        : !isWindowValid
                                          ? "Select a production start date first."
                                          : "Add labor hours for every customized asset."}
                                    </p>
                                  )}
                              </div>
                            </div>
                            {!assignmentReadOnly && (
                              <Button
                                variant="solid"
                                disabled={
                                  !isWindowValid ||
                                  !laborSummary.allValid ||
                                  deadlineUnavailable
                                }
                                onClick={handleAutoAssignPreview}
                              >
                                <Sparkles size={15} />
                                Generate crew
                              </Button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <>
                          {assignmentReadOnly && (
                            <div className="flex items-center gap-2 rounded-lg border border-line bg-elev/40 px-3.5 py-2.5 text-xs text-muted-foreground">
                              <Lock size={14} />
                              {effectiveConfirmedLock
                                ? "Locked after confirmation"
                                : effectiveProductionStarted
                                  ? "Production already started — editing is locked."
                                  : "Deadline passed"}
                            </div>
                          )}

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div className="rounded-xl border border-line bg-elev/40 p-4">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs text-muted-foreground">
                                  Production crew
                                </p>
                                <Tooltip
                                  content={`Recommended: ${laborSummary.recommendedProductionCrew} crew across ${productionDays} production ${productionDays === 1 ? "day" : "days"
                                    } (8h/person/day).`}
                                >
                                  <button
                                    type="button"
                                    aria-label="Production crew info"
                                    className="inline-flex cursor-help items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                  >
                                    <Users size={16} aria-hidden />
                                  </button>
                                </Tooltip>
                              </div>
                              <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                                {uniqueProductionEmails.length}{" "}
                                {uniqueProductionEmails.length === 1
                                  ? "person"
                                  : "people"}
                              </p>
                              <p className="mt-0.5 text-[11px] text-muted-foreground">
                                Recommended:{" "}
                                {laborSummary.recommendedProductionCrew}
                              </p>
                            </div>
                            <div className="rounded-xl border border-line bg-elev/40 p-4">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs text-muted-foreground">
                                  Onsite crew
                                </p>
                                <Tooltip
                                  content={`1 person per 15–25 guests (minimum 2): recommended range ${guestStaffing.rangeLabel}.`}
                                >
                                  <button
                                    type="button"
                                    aria-label="Onsite crew info"
                                    className="inline-flex cursor-help items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                  >
                                    <Users size={16} aria-hidden />
                                  </button>
                                </Tooltip>
                              </div>
                              <div className="mt-1 flex items-center gap-2">
                                {!assignmentReadOnly && (
                                  <button
                                    type="button"
                                    aria-label="Decrease onsite crew target"
                                    disabled={desiredOnsiteCount <= guestStaffing.minCrew}
                                    onClick={() =>
                                      handleOnsiteCountChange(
                                        desiredOnsiteCount - 1,
                                      )
                                    }
                                    className="grid size-7 place-items-center rounded border border-line bg-card text-foreground hover:bg-elev disabled:opacity-40"
                                  >
                                    −
                                  </button>
                                )}
                                {!assignmentReadOnly ? (
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    aria-label="Onsite crew count"
                                    value={onsiteCountInput}
                                    onChange={(e) => {
                                      const digitsOnly = e.target.value.replace(
                                        /[^\d]/g,
                                        "",
                                      )
                                      setOnsiteCountInput(digitsOnly)
                                    }}
                                    onBlur={commitOnsiteCountInput}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault()
                                        commitOnsiteCountInput()
                                        e.currentTarget.blur()
                                      } else if (e.key === "Escape") {
                                        setOnsiteCountInput(
                                          String(desiredOnsiteCount),
                                        )
                                        e.currentTarget.blur()
                                      }
                                    }}
                                    className="h-7 w-11 rounded border border-line bg-card px-1.5 text-center text-sm font-semibold tabular-nums text-foreground outline-none transition-colors focus:border-ring focus:ring-1 focus:ring-ring"
                                  />
                                ) : (
                                  <p className="text-xl font-semibold tabular-nums text-foreground">
                                    {desiredOnsiteCount}
                                  </p>
                                )}
                                {!assignmentReadOnly && (
                                  <button
                                    type="button"
                                    aria-label="Increase onsite crew target"
                                    disabled={desiredOnsiteCount >= guestStaffing.maxCrew}
                                    onClick={() =>
                                      handleOnsiteCountChange(
                                        desiredOnsiteCount + 1,
                                      )
                                    }
                                    className="grid size-7 place-items-center rounded border border-line bg-card text-foreground hover:bg-elev disabled:opacity-40"
                                  >
                                    +
                                  </button>
                                )}
                                <span className="text-[11px] text-muted-foreground">
                                  (range {guestStaffing.rangeLabel})
                                </span>
                              </div>
                              <p className="mt-0.5 text-[11px] text-muted-foreground">
                                {order.pax} guests
                              </p>
                            </div>
                            <div className="rounded-xl border border-line bg-elev/40 p-4">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs text-muted-foreground">
                                  Event team
                                </p>
                                <Tooltip content="Unique crew members assigned across production and onsite duty.">
                                  <button
                                    type="button"
                                    aria-label="Event team info"
                                    className="inline-flex cursor-help items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                  >
                                    <Users size={16} aria-hidden />
                                  </button>
                                </Tooltip>
                              </div>
                              <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                                {uniqueEventTeamEmails.length}{" "}
                                {uniqueEventTeamEmails.length === 1
                                  ? "person"
                                  : "people"}
                              </p>
                              <p className="mt-0.5 text-[11px] text-muted-foreground">
                                Unique people across production & onsite
                              </p>
                            </div>
                          </div>

                          {!assignmentReadOnly && (
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-elev/40 px-4 py-3">
                              <p className="text-xs text-muted-foreground">
                                Preview generated from phase-specific crew
                                availability. Adjust assignments below or
                                regenerate.
                              </p>
                              {hasUnsavedDraft && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="h-8 px-3 text-xs"
                                  onClick={handleDiscardDraft}
                                >
                                  Discard draft
                                </Button>
                              )}
                              {(!hasUnsavedDraft || onsiteDraftEmails.length < Math.min(desiredOnsiteCount, onsiteFreePool.length)) && (
                                <Button
                                  variant="outline"
                                  className="h-8 px-3 text-xs"
                                  disabled={
                                    !isWindowValid ||
                                    !laborSummary.allValid ||
                                    deadlineUnavailable
                                  }
                                  onClick={handleAutoAssignPreview}
                                >
                                  <Sparkles size={13} />
                                  Generate crew
                                </Button>
                              )}
                            </div>
                          )}

                          {/* Production Crew per Job */}
                          {eventJobs.length > 0 && (
                            <div className="space-y-3">
                              <h3 className="text-sm font-semibold text-foreground">
                                Production crew
                              </h3>
                              {eventJobs.map((job) => {
                                const draft = jobDrafts[job.id] ?? {
                                  estHours: "",
                                  basis: "per-unit" as const,
                                  minCrew: 1,
                                  participants: [],
                                  leadEmail: "",
                                }
                                const calc = laborSummary.perJob[job.id]
                                const isGroup =
                                  draft.participants.length > 1 ||
                                  draft.minCrew > 1

                                return (
                                  <div
                                    key={job.id}
                                    className="space-y-3 rounded-xl border border-line bg-elev/30 p-4"
                                  >
                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                      <div className="flex min-w-0 items-center gap-3">
                                        {job.spec.referenceImages[0] && (
                                          <img
                                            src={job.spec.referenceImages[0]}
                                            alt=""
                                            className="size-9 shrink-0 rounded-lg border border-line object-cover"
                                          />
                                        )}
                                        <div className="min-w-0">
                                          <p className="text-sm font-semibold text-foreground">
                                            {job.spec.name}
                                          </p>
                                          <p className="text-xs text-muted-foreground">
                                            {job.spec.requestedQty}{" "}
                                            {job.spec.requestedQty === 1
                                              ? "item"
                                              : "items"}
                                            , {draft.estHours || "0"}h per item,{" "}
                                            {calc?.totalHours ?? 0}h total
                                          </p>
                                        </div>
                                      </div>
                                      <Badge tone="neutral">
                                        {isGroup
                                          ? `Group of ${draft.participants.length}`
                                          : "Individual"}
                                      </Badge>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2">
                                      {draft.participants.length === 0 ? (
                                        <span className="text-xs text-muted-foreground">
                                          No crew assigned yet.
                                        </span>
                                      ) : (
                                        draft.participants.map((email) => {
                                          const isLead =
                                            draft.leadEmail.toLowerCase() ===
                                            email.toLowerCase()
                                          const booked = productionPhaseBookings.get(
                                            email.toLowerCase(),
                                          )
                                          return (
                                            <span
                                              key={email}
                                              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 py-1 text-xs"
                                            >
                                              <span className="font-medium text-foreground">
                                                {crewNameByEmail.get(
                                                  email.toLowerCase(),
                                                ) ?? email}
                                              </span>
                                              {isLead && (
                                                <Badge tone="warning">
                                                  Reporter
                                                </Badge>
                                              )}
                                              {booked && booked.length > 0 && (
                                                <Tooltip
                                                  content={`Booked: ${booked.map((b: { eventTitle: string }) => b.eventTitle).join(", ")}`}
                                                >
                                                  <AlertTriangle
                                                    size={12}
                                                    className="text-amber-400"
                                                  />
                                                </Tooltip>
                                              )}
                                            </span>
                                          )
                                        })
                                      )}
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          )}

                          {/* Dispatch and Onsite */}
                          <div className="space-y-3">
                            <h3 className="text-sm font-semibold text-foreground">
                              Dispatch and onsite
                            </h3>
                            <div className="space-y-4 rounded-xl border border-line bg-elev/30 p-4">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-xs text-muted-foreground">
                                  Truck loading and onsite asset monitoring (
                                  {formatManilaShortDate(eventDateKey)})
                                </p>
                                <Badge tone="neutral">
                                  {onsiteDraftEmails.length} onsite
                                </Badge>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                {onsiteDraftEmails.length === 0 ? (
                                  <span className="text-xs text-muted-foreground">
                                    No onsite crew selected yet.
                                  </span>
                                ) : (
                                  onsiteDraftEmails.map((email) => {
                                    const isLead =
                                      onsiteLeadDraft.toLowerCase() ===
                                      email.toLowerCase()
                                    const booked = onsitePhaseBookings.get(
                                      email.toLowerCase(),
                                    )
                                    return (
                                      <span
                                        key={email}
                                        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 py-1 text-xs"
                                      >
                                        <span className="font-medium text-foreground">
                                          {crewNameByEmail.get(
                                            email.toLowerCase(),
                                          ) ?? email}
                                        </span>
                                        {isLead && (
                                          <Badge tone="warning">Reporter</Badge>
                                        )}
                                        {booked && booked.length > 0 && (
                                          <Tooltip
                                            content={`Booked: ${booked.map((b: { eventTitle: string }) => b.eventTitle).join(", ")}`}
                                          >
                                            <AlertTriangle
                                              size={12}
                                              className="text-amber-400"
                                            />
                                          </Tooltip>
                                        )}
                                      </span>
                                    )
                                  })
                                )}
                              </div>
                            </div>
                          </div>
                        </>
                      )}

                      {(planGenerated || shortageFlagged) && hasShortage && (
                        <div className="@container flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl border border-danger/15 bg-danger/5 p-4">
                          {shortageDetails}
                          <Button
                            variant="danger"
                            className="ml-auto shrink-0 @2xl:mt-7"
                            disabled={shortageFlagged || assignmentReadOnly}
                            onClick={async () => {
                              const result = await flagEventCrewShortage(actor, order.eventId)
                              notify(
                                result.ok && (result as { savedToStorage?: boolean }).savedToStorage !== false
                                  ? "Crew shortage flagged."
                                  : !result.ok
                                    ? result.error
                                    : (result as { persistenceWarning?: string }).persistenceWarning ||
                                      "Unable to save your changes. Please try again.",
                              )
                            }}
                          >
                            {shortageFlagged
                              ? "Crew shortage flagged"
                              : "Flag crew shortage"}
                          </Button>
                        </div>
                      )}

                      <div
                        className={cx(
                          "flex flex-wrap items-center gap-3 border-t border-line pt-4",
                          eventJobs.length > 0
                            ? "justify-between"
                            : "justify-end",
                        )}
                      >
                        {eventJobs.length > 0 && (
                          <Button variant="outline" onClick={() => goToStep(1)}>
                            Back
                          </Button>
                        )}
                        <div className="flex flex-wrap items-center gap-3">
                          {!canOpenConfirmStep && (
                            <span className="text-xs text-muted-foreground">
                              {hasShortage && !qualityInspectionEnabled
                                ? "Resolve the crew shortage before continuing."
                                : !planGenerated
                                  ? "Generate a valid crew assignment before continuing."
                                  : "Assign crew for all required roles before continuing."}
                            </span>
                          )}
                          <Button
                            variant="solid"
                            disabled={!canOpenConfirmStep}
                            onClick={() => goToStep(3)}
                          >
                            Continue to confirmation
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* STEP 3: CONFIRM */}
                  {step === 3 && (
                    <div className="space-y-5">
                      <div
                        className={cx(
                          "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3.5",
                          effectiveConfirmedLock
                            ? "border-emerald-500/30 bg-emerald-500/10"
                            : "border-amber-500/30 bg-amber-500/10",
                        )}
                      >
                        <div className="flex items-center gap-3">
                          {effectiveConfirmedLock ? (
                            <CheckCircle2
                              size={18}
                              className="shrink-0 text-emerald-500"
                            />
                          ) : (
                            <Clock3
                              size={18}
                              className="shrink-0 text-amber-500"
                            />
                          )}
                          <div>
                            <p className="text-sm font-semibold text-foreground">
                              {effectiveConfirmedLock
                                ? "Confirmed"
                                : "Not confirmed yet"}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {effectiveConfirmedLock
                                ? "Production plan and crew roster are saved in the operations store."
                                : "Review both schedules and confirm to save assignments."}
                            </p>
                          </div>
                        </div>
                      </div>

                      {/* Side-by-side Production & Dispatch/Onsite Schedules */}
                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <div className="overflow-hidden rounded-xl border border-line bg-elev/30">
                          <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
                            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-fg/[0.04] text-muted-foreground">
                              <Wrench className="size-4" aria-hidden="true" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-semibold text-foreground">
                                Production schedule
                              </p>
                              <p className="mt-0.5 text-xs text-muted-foreground">
                                Customized asset crews
                              </p>
                            </div>
                          </div>

                          {eventJobs.length === 0 ? (
                            <p className="px-4 py-4 text-xs text-muted-foreground">
                              No custom fabrication jobs for this event.
                            </p>
                          ) : (
                            <div className="space-y-2.5 p-4">
                              {eventJobs.map((job) => {
                                const draft = jobDrafts[job.id]
                                const count =
                                  draft?.participants.length ?? 0
                                const leadEmail =
                                  draft?.leadEmail || draft?.participants[0]
                                const thumb =
                                  job.verifiedPhotoUrl ||
                                  job.spec.referenceImages?.[0] ||
                                  ""
                                return (
                                  <div
                                    key={job.id}
                                    className="space-y-3 rounded-xl border border-line bg-card/60 p-3.5 text-xs"
                                  >
                                    <div className="flex items-center gap-2.5">
                                      {thumb ? (
                                        <img
                                          src={thumb}
                                          alt={job.spec.name}
                                          className="size-8 shrink-0 rounded-md border border-line bg-elev object-cover"
                                        />
                                      ) : (
                                        <div
                                          aria-hidden="true"
                                          className="grid size-8 shrink-0 place-items-center rounded-md border border-line bg-elev text-muted-foreground"
                                        >
                                          <ImageIcon className="size-3.5" />
                                        </div>
                                      )}
                                      <span className="min-w-0 break-words text-sm font-semibold leading-snug text-foreground">
                                        {job.spec.name}
                                      </span>
                                    </div>

                                    <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-3">
                                      <div className="min-w-0">
                                        <p className="text-[11px] text-muted-foreground">
                                          Window
                                        </p>
                                        <p className="mt-0.5 break-words font-semibold text-foreground">
                                          {startDate
                                            ? `${formatManilaMonthDay(startDate)} – ${formatManilaMonthDay(deadlineDate)}`
                                            : "—"}
                                        </p>
                                      </div>
                                      <div className="min-w-0">
                                        <p className="text-[11px] text-muted-foreground">
                                          Crew
                                        </p>
                                        <p className="mt-0.5 break-words font-semibold text-foreground">
                                          {count > 1
                                            ? `Group of ${count}`
                                            : count === 1
                                              ? "Individual"
                                              : "Unassigned"}
                                        </p>
                                      </div>
                                      <div className="min-w-0">
                                        <p className="text-[11px] text-muted-foreground">
                                          Reporter / lead
                                        </p>
                                        <p className="mt-0.5 break-words font-semibold text-foreground">
                                          {leadEmail
                                            ? (crewNameByEmail.get(
                                              leadEmail.toLowerCase(),
                                            ) ?? leadEmail)
                                            : "—"}
                                        </p>
                                      </div>
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>

                        <div className="overflow-hidden rounded-xl border border-line bg-elev/30">
                          <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
                            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-fg/[0.04] text-muted-foreground">
                              <Truck className="size-4" aria-hidden="true" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-semibold text-foreground">
                                Dispatch &amp; onsite schedule
                              </p>
                              <p className="mt-0.5 text-xs text-muted-foreground">
                                Truck loading and onsite asset monitoring
                              </p>
                            </div>
                          </div>

                          <div className="divide-y divide-line text-xs">
                            <div className="px-4 py-3">
                              <p className="text-[11px] text-muted-foreground">
                                Event date
                              </p>
                              <p className="mt-1 font-semibold text-foreground">
                                {formatManilaShortDate(eventDateKey, true)}
                              </p>
                            </div>
                            <div className="px-4 py-3">
                              <p className="text-[11px] text-muted-foreground">
                                Onsite crew
                              </p>
                              <div className="mt-1.5 flex flex-wrap gap-1.5">
                                {onsiteDraftEmails.length === 0 ? (
                                  <span className="text-muted-foreground">
                                    None assigned
                                  </span>
                                ) : (
                                  onsiteDraftEmails.map((email) => {
                                    const crewName =
                                      crewNameByEmail.get(
                                        email.toLowerCase(),
                                      ) ?? email
                                    const crewNumMatch =
                                      crewName.match(/crew\s+(\d+)/i)
                                    const initials = crewNumMatch
                                      ? `C${crewNumMatch[1]}`
                                      : crewName
                                        .split(/\s+/)
                                        .filter(Boolean)
                                        .slice(0, 2)
                                        .map((p) => p[0]?.toUpperCase() ?? "")
                                        .join("") || "?"
                                    return (
                                      <span
                                        key={email}
                                        className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card/80 py-1 pl-1.5 pr-2.5 text-xs font-medium text-foreground"
                                      >
                                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-fg/10 text-[10px] font-semibold text-muted-foreground">
                                          {initials}
                                        </span>
                                        <span>{crewName}</span>
                                      </span>
                                    )
                                  })
                                )}
                              </div>
                            </div>
                            <div className="px-4 py-3">
                              <p className="text-[11px] text-muted-foreground">
                                Onsite team lead / reporter
                              </p>
                              <div className="mt-1 flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-foreground">
                                  {onsiteLeadDraft
                                    ? (crewNameByEmail.get(
                                      onsiteLeadDraft.toLowerCase(),
                                    ) ?? onsiteLeadDraft)
                                    : "Not selected"}
                                </span>
                                {onsiteLeadDraft && (
                                  <Badge tone="success">Lead</Badge>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Crew Notifications Table */}
                      {(() => {
                        const prodCrew = new Set<string>()
                        for (const j of eventJobs) {
                          const d = jobDrafts[j.id]
                          if (d) {
                            for (const em of d.participants) {
                              if (em) prodCrew.add(em.toLowerCase())
                            }
                            if (d.leadEmail) {
                              prodCrew.add(d.leadEmail.toLowerCase())
                            }
                          }
                          for (const em of j.participantEmails ?? []) {
                            if (em) prodCrew.add(em.toLowerCase())
                          }
                          for (const em of j.assignedCrewEmails ?? []) {
                            if (em) prodCrew.add(em.toLowerCase())
                          }
                          if (j.productionLeadEmail) {
                            prodCrew.add(j.productionLeadEmail.toLowerCase())
                          }
                        }
                        const onsiteSet = new Set<string>(
                          [
                            ...onsiteDraftEmails,
                            ...(onsiteLeadDraft ? [onsiteLeadDraft] : []),
                          ]
                            .filter(Boolean)
                            .map((e) => e.toLowerCase()),
                        )
                        const allEmails = Array.from(
                          new Set([...prodCrew, ...onsiteSet]),
                        )
                        const deliveryRecords = (
                          state.crewNotificationDeliveries ?? []
                        ).filter(
                          (d) =>
                            d.eventId === order.eventId &&
                            Boolean(d.deliveredAt?.trim()),
                        )
                        const deliverySet = new Set(
                          deliveryRecords.map((d) => d.crewEmail.toLowerCase()),
                        )

                        return (
                          <div className="overflow-hidden rounded-xl border border-line bg-card">
                            <div className="border-b border-line bg-elev/40 px-4 py-2.5">
                              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                Crew notifications
                              </h4>
                            </div>
                            {allEmails.length === 0 ? (
                              <p className="px-4 py-3 text-xs text-muted-foreground">
                                Assign production or onsite crew to review
                                notification delivery status.
                              </p>
                            ) : (() => {
                              const isEmailNotified = (em: string) =>
                                deliverySet.has(em) ||
                                isCrewPlanConfirmedForEmail(
                                  state,
                                  order,
                                  draftCrewIds[em] !== undefined
                                    ? { accountId: draftCrewIds[em], email: em }
                                    : em,
                                )
                              const widestStatusLabel = allEmails.some(
                                (em) => !isEmailNotified(em),
                              )
                                ? "Delivery status unavailable"
                                : "Notified"
                              return (
                                <div className="overflow-x-auto">
                                  <table className="w-full border-collapse text-left text-xs">
                                    <thead>
                                      <tr className="border-b border-line bg-elev/20 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                                        <th className="px-4 py-2">Name</th>
                                        <th className="px-4 py-2 text-left">Role</th>
                                        <th className="px-4 py-2 text-right">
                                          <span className="inline-grid place-items-center">
                                            <span className="col-start-1 row-start-1">
                                              Status
                                            </span>
                                            <span
                                              aria-hidden
                                              className="invisible col-start-1 row-start-1 h-0 overflow-hidden normal-case tracking-normal"
                                            >
                                              <Badge tone="neutral">
                                                {widestStatusLabel}
                                              </Badge>
                                            </span>
                                          </span>
                                        </th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-line">
                                      {allEmails.map((em) => {
                                        const isProd = prodCrew.has(em)
                                        const isOnsite = onsiteSet.has(em)
                                        const roleLabel =
                                          isProd && isOnsite
                                            ? "Production & Onsite"
                                            : isProd
                                              ? "Production"
                                              : "Onsite"
                                        const isNotified = isEmailNotified(em)
                                        return (
                                          <tr key={em}>
                                            <td className="px-4 py-2.5 font-medium text-foreground">
                                              {crewNameByEmail.get(em) ?? em}
                                            </td>
                                            <td className="px-4 py-2.5 text-left text-muted-foreground">
                                              {roleLabel}
                                            </td>
                                            <td className="px-4 py-2.5 text-right">
                                              <Badge
                                                tone={
                                                  isNotified
                                                    ? "success"
                                                    : "neutral"
                                                }
                                              >
                                                {isNotified
                                                  ? "Notified"
                                                  : "Delivery status unavailable"}
                                              </Badge>
                                            </td>
                                          </tr>
                                        )
                                      })}
                                    </tbody>
                                  </table>
                                </div>
                              )
                            })()}
                          </div>
                        )
                      })()}

                      {hasShortage && (
                        <div className="@container flex rounded-xl border border-danger/15 bg-danger/5 p-4">
                          {shortageDetails}
                        </div>
                      )}

                      {!assignmentReadOnly && !canConfirmNow && (
                        <p className="text-xs text-rose-400">
                          Complete a valid production window, labor hours, and
                          crew assignment for every customized asset before
                          confirming.
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                        <Button variant="outline" onClick={() => goToStep(2)}>
                          Back
                        </Button>
                        {effectiveConfirmedLock ? (
                          <div className="flex flex-wrap items-center gap-3">
                            {effectiveProductionStarted && (
                              <span className="text-xs text-muted-foreground">
                                Production already started
                              </span>
                            )}
                            {!effectiveProductionStarted && deadlinePassed && (
                              <span className="text-xs text-muted-foreground">
                                Deadline passed
                              </span>
                            )}
                            <Button
                              variant="outline"
                              disabled={
                                effectiveProductionStarted || deadlinePassed
                              }
                              onClick={() => setEditResetOpen(true)}
                            >
                              Edit assignment
                            </Button>
                          </div>
                        ) : effectiveProductionStarted ? (
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            <Lock size={14} />
                            Production already started — editing is locked.
                          </div>
                        ) : (
                          <Button
                            variant="solid"
                            disabled={savingPlan || !canConfirmNow}
                            onClick={() => {
                              setConfirmError(null)
                              setConfirmModalOpen(true)
                            }}
                          >
                            <Users size={15} />
                            Confirm assignment
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </Card>
            </div>
          )}
        </div>
      )}

      {crewAvailabilityOpen && !embedded && (
        <CrewAvailabilityModal
          open={crewAvailabilityOpen}
          initialDate={eventDateKey}
          onClose={() => setCrewAvailabilityOpen(false)}
          state={state}
          availableCrew={availableCrew}
        />
      )}

      {/* Confirmation Modal */}
      <Modal
        open={confirmModalOpen}
        onClose={() => {
          if (!savingPlan) {
            setConfirmError(null)
            setConfirmModalOpen(false)
          }
        }}
        title="Confirm this assignment?"
        hideHeader
        panelClassName="max-w-md p-6"
      >
        <div className="relative space-y-5">
          <button
            type="button"
            disabled={savingPlan}
            onClick={() => {
              setConfirmError(null)
              setConfirmModalOpen(false)
            }}
            aria-label="Close"
            className="absolute right-0 top-0 grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-elev hover:text-foreground disabled:opacity-40"
          >
            <X size={16} />
          </button>

          <div className="space-y-3 pt-1 text-center">
            <div className="mx-auto grid size-11 place-items-center rounded-full bg-emerald-500/15 text-emerald-500 ring-1 ring-inset ring-emerald-500/25">
              <Check size={18} />
            </div>

            <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
              Final review
            </p>

            <h2 className="text-xl font-semibold tracking-tight text-foreground">
              Confirm this assignment?
            </h2>
          </div>

          <p className="text-left text-sm leading-relaxed text-muted-foreground">
            <strong className="font-medium text-foreground">
              {order?.eventTitle}
            </strong>{" "}
            will be confirmed with {uniqueEventTeamEmails.length} assigned crew{" "}
            {uniqueEventTeamEmails.length === 1 ? "member" : "members"}. You can
            edit later, but changes reset the confirmation.
          </p>

          {confirmError && (
            <p
              role="alert"
              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400"
            >
              {confirmError}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              variant="ghost"
              disabled={savingPlan}
              onClick={() => {
                setConfirmError(null)
                setConfirmModalOpen(false)
              }}
            >
              Review again
            </Button>
            <Button
              variant="solid"
              disabled={savingPlan}
              onClick={handleConfirmPlan}
            >
              {savingPlan ? "Saving…" : "Confirm assignment"}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reset Confirmation / Edit Assignment Modal */}
      <Modal
        open={editResetOpen}
        onClose={() => setEditResetOpen(false)}
        title="Edit this assignment?"
        hideHeader
        panelClassName="max-w-md p-6"
      >
        <div className="relative space-y-5">
          <button
            type="button"
            onClick={() => setEditResetOpen(false)}
            aria-label="Close"
            className="absolute right-0 top-0 grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-elev hover:text-foreground"
          >
            <X size={16} />
          </button>

          <div className="space-y-3 pt-1 text-center">
            <div className="mx-auto grid size-11 place-items-center rounded-full bg-amber-500/15 text-amber-400 ring-1 ring-inset ring-amber-500/25">
              <AlertTriangle size={18} />
            </div>
            <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
              Reset confirmation
            </p>
            <h2 className="text-xl font-semibold tracking-tight text-foreground">
              Edit this assignment?
            </h2>
          </div>

          <p className="text-left text-sm leading-relaxed text-muted-foreground">
            This reopens the production window and labor hours, and clears the
            automatic crew plan. You will need to review and confirm again.
          </p>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={() => setEditResetOpen(false)}>
              Keep assignment
            </Button>
            <Button variant="danger" onClick={handleResetConfirmedForEdit}>
              Reset and edit
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reference Images Modal */}
      {(() => {
        const refJob = eventJobs.find((j) => j.id === referenceJobId)
        return (
          <Modal
            open={Boolean(refJob)}
            onClose={() => setReferenceJobId(null)}
            title={refJob ? `${refJob.spec.name} — References` : "References"}
            panelClassName="max-w-2xl"
          >
            {refJob && (
              <div className="space-y-4">
                <p className="text-xs text-muted-foreground">
                  {order?.eventTitle} · {refJob.spec.referenceImages.length}{" "}
                  reference{" "}
                  {refJob.spec.referenceImages.length === 1
                    ? "image"
                    : "images"}
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {refJob.spec.referenceImages.map((imgUrl, idx) => (
                    <div
                      key={`${refJob.id}-ref-${idx}`}
                      className="overflow-hidden rounded-xl border border-line bg-elev only:col-span-full"
                    >
                      <img
                        src={imgUrl}
                        alt={`${refJob.spec.name} reference ${idx + 1}`}
                        className={refJob.spec.referenceImages.length === 1 ? "max-h-[60dvh] w-full object-contain" : "h-52 w-full object-cover"}
                      />
                    </div>
                  ))}
                </div>
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    onClick={() => setReferenceJobId(null)}
                  >
                    Close
                  </Button>
                </div>
              </div>
            )}
          </Modal>
        )
      })()}
    </div>
  )
}
