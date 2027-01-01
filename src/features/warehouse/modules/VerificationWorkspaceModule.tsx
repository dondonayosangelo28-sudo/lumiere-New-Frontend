import { useEffect, useMemo, useState } from "react"
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  FileQuestion,
  Search,
  Send,
} from "lucide-react"
import { SelectField } from "../../../components/admin/AdminKit"
import Drawer from "../../../components/overlay/Drawer"
import FullscreenPhotoViewer from "../../../components/overlay/FullscreenPhotoViewer"
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  cx,
} from "../../../components/ui/ui"
import {
  approveProductionJobFinishedWork,
  requestProductionJobCorrections,
  useOperationsStore,
  type FabricationJob,
  type OperationsNavigationContext,
  type OpsActor,
  type VerificationSubmission,
  type WarehouseOrderRequest,
} from "../../../operations/store"
import { Visual, fmtStamp, textareaCls } from "../../event-manager/shared"
import { notifyMutationResult, useNotify } from "../warehouse-shared"
import {
  extractManilaDateKey,
  formatManilaDateTile,
  formatManilaMonthDay,
  getInitials,
  getManilaTodayKey,
} from "./crewSchedulingUtils"
import {
  ASSET_STATUS_LABELS,
  getEventProductionBounds,
  getJobProgressMetrics,
  manilaDaysBetween,
} from "./productionHelpers"

type TabKey = "Queue" | "History"
type SortOrder = "oldest" | "newest"

type SendBackDraft = {
  open: boolean
  reason: string
  responsibleWorkers: string[]
}

function formatShortManilaDateTime(iso: string | undefined): string {
  if (!iso) return "Time not recorded"
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return "Time not recorded"
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ms))
}

type CorrectionRequestEntry = NonNullable<
  FabricationJob["correctionRequests"]
>[number]

function findMatchingCorrection(
  job: FabricationJob,
  sub: VerificationSubmission,
  nextSubSubmittedAt?: string,
): CorrectionRequestEntry | undefined {
  const subMs = Date.parse(sub.submittedAt) || 0
  const nextMs = nextSubSubmittedAt
    ? Date.parse(nextSubSubmittedAt) || Number.POSITIVE_INFINITY
    : Number.POSITIVE_INFINITY
  return (job.correctionRequests ?? []).find((c) => {
    const reqMs = Date.parse(c.requestedAt) || 0
    return reqMs >= subMs && reqMs <= nextMs
  })
}

function getSubmissionOutcome(
  job: FabricationJob,
  sub: VerificationSubmission,
  nextSubSubmittedAt?: string,
): "Awaiting verification" | "Approved" | "Sent back" {
  const lastSubId = job.submissions?.[job.submissions.length - 1]?.id
  if (
    job.approval?.submissionId === sub.id ||
    (job.status === "Ready to Load" && sub.id === lastSubId)
  ) {
    return "Approved"
  }
  if (job.status === "Awaiting Verification" && sub.id === lastSubId) {
    return "Awaiting verification"
  }
  const matchedCorr = findMatchingCorrection(job, sub, nextSubSubmittedAt)
  if (matchedCorr || job.status === "Needs Correction") {
    return "Sent back"
  }
  return job.status === "Ready to Load" ? "Approved" : "Sent back"
}

function displayQueueStatusLabel(
  status: "Awaiting verification" | "Approved" | "Sent back",
): string {
  if (status === "Awaiting verification") {
    return ASSET_STATUS_LABELS["Awaiting verification"]
  }
  if (status === "Sent back") return "Sent back"
  return "Approved"
}

function StatusDotBadge({
  status,
}: {
  status: "Awaiting verification" | "Approved" | "Sent back"
}) {
  const tone =
    status === "Approved"
      ? "success"
      : status === "Sent back"
        ? "danger"
        : "info"
  const dotCls =
    status === "Approved"
      ? "bg-emerald-400"
      : status === "Sent back"
        ? "bg-rose-400"
        : "bg-sky-400"
  return (
    <Badge tone={tone}>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className={cx("size-1.5 rounded-full", dotCls)} />
        {displayQueueStatusLabel(status)}
      </span>
    </Badge>
  )
}

export default function VerificationWorkspaceModule({
  actor,
  initialEventId,
  initialJobId,
  embedded = false,
  onNavigate,
  onOpenModule,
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
  const todayKey = getManilaTodayKey()

  const [tab, setTab] = useState<TabKey>("Queue")
  const [query, setQuery] = useState("")
  const [eventFilter, setEventFilter] = useState(initialEventId ?? "")
  const [statusFilter, setStatusFilter] = useState("")
  const [sourceFilter, setSourceFilter] = useState("")
  const [sortOrder, setSortOrder] = useState<SortOrder>("oldest")
  const [detailJobId, setDetailJobId] = useState<string | null>(
    () => initialJobId || null,
  )
  const [expandedEventIds, setExpandedEventIds] = useState<string[]>(() => {
    if (initialJobId) {
      const targetJob = state.fabricationJobs.find((j) => j.id === initialJobId)
      if (targetJob) return [targetJob.eventId]
    }
    if (embedded && initialEventId) return [initialEventId]
    return []
  })

  useEffect(() => {
    if (initialEventId !== undefined) {
      setEventFilter(initialEventId)
    }
    if (embedded) {
      setDetailJobId(initialJobId || null)
      setQuery("")
      setStatusFilter("")
      setSourceFilter("")
      setTab("Queue")
      setExpandedEventIds(initialEventId ? [initialEventId] : [])
    }
  }, [embedded, initialEventId, initialJobId])

  useEffect(() => {
    if (initialJobId) {
      setTab("Queue")
      setDetailJobId(initialJobId)
      const job = state.fabricationJobs.find((j) => j.id === initialJobId)
      if (job) {
        setExpandedEventIds([job.eventId])
      }
    }
  }, [initialJobId, state.fabricationJobs])

  const effectiveEventFilter = embedded ? (initialEventId ?? "") : eventFilter

  const orderMap = useMemo(
    () => new Map(state.orderRequests.map((o) => [o.eventId, o])),
    [state.orderRequests],
  )

  const scopedJobs = useMemo(
    () =>
      embedded
        ? state.fabricationJobs.filter(
          (j) => Boolean(initialEventId) && j.eventId === initialEventId,
        )
        : state.fabricationJobs,
    [embedded, initialEventId, state.fabricationJobs],
  )

  const getReporterName = (
    job: FabricationJob,
    order: WarehouseOrderRequest | undefined,
  ) => {
    const latest = job.submissions?.[job.submissions.length - 1]
    if (latest?.submittedByName) return latest.submittedByName
    if (job.productionLeadName) return job.productionLeadName
    const leadEmail = (
      job.productionLeadEmail ||
      job.participantEmails?.[0] ||
      job.assignedCrewEmails[0] ||
      ""
    ).toLowerCase()
    const rosterMatch = order?.eventRoster?.find(
      (r) => r.crewEmail.toLowerCase() === leadEmail,
    )
    return rosterMatch?.crewName || leadEmail || "Assigned reporter"
  }

  const stats = useMemo(() => {
    const waiting = scopedJobs.filter(
      (j) => j.status === "Awaiting Verification",
    ).length
    const approvedThisWeek = scopedJobs.filter((j) => {
      if (j.status !== "Ready to Load" && !j.approval) return false
      const dateKey = extractManilaDateKey(
        j.approval?.verifiedAt ?? j.verifiedAt,
      )
      if (!dateKey) return false
      const age = manilaDaysBetween(dateKey, todayKey)
      return age >= 0 && age <= 6
    }).length
    const sentBack = scopedJobs.reduce(
      (sum, j) => sum + (j.correctionRequests?.length ?? 0),
      0,
    )

    const eventIds = new Set(scopedJobs.map((j) => j.eventId))
    let checkWindow = 0
    const windowBanners: {
      eventId: string
      eventTitle: string
      daysToEvent: number
      deadlineDate: string
      countdown: string
    }[] = []

    for (const eid of eventIds) {
      const order = orderMap.get(eid)
      const jobs = scopedJobs.filter((j) => j.eventId === eid)
      const bounds = getEventProductionBounds(order, jobs)
      const allReady = jobs.every((j) => j.status === "Ready to Load")
      const daysToEvent = manilaDaysBetween(todayKey, bounds.eventDate)
      if (!allReady && daysToEvent >= 0 && daysToEvent <= 2) {
        checkWindow += 1
        const diffDeadline = manilaDaysBetween(todayKey, bounds.deadlineDate)
        windowBanners.push({
          eventId: eid,
          eventTitle: order?.eventTitle ?? jobs[0].eventTitle,
          daysToEvent,
          deadlineDate: bounds.deadlineDate,
          countdown:
            diffDeadline < 0
              ? `Deadline passed ${Math.abs(diffDeadline)}d ago`
              : `Deadline in ${diffDeadline}d`,
        })
      }
    }

    return { waiting, approvedThisWeek, sentBack, checkWindow, windowBanners }
  }, [orderMap, scopedJobs, todayKey])

  const queueGroups = useMemo(() => {
    if (sourceFilter === "Onsite update") return []
    const q = query.trim().toLowerCase()
    const jobsByEvent = new Map<string, FabricationJob[]>()
    for (const j of scopedJobs) {
      const list = jobsByEvent.get(j.eventId) ?? []
      list.push(j)
      jobsByEvent.set(j.eventId, list)
    }

    const groups: {
      eventId: string
      eventTitle: string
      venue: string
      eventDate: string
      order: WarehouseOrderRequest | undefined
      items: {
        job: FabricationJob
        status: "Awaiting verification" | "Approved" | "Sent back"
        reporterName: string
        latestTimestamp: number
        latestIso: string
        submissionCount: number
        waiting: boolean
      }[]
      waitingCount: number
    }[] = []

    for (const [eid, jobs] of jobsByEvent.entries()) {
      if (effectiveEventFilter && eid !== effectiveEventFilter) continue
      const order = orderMap.get(eid)
      const bounds = getEventProductionBounds(order, jobs)
      const eventTitle = order?.eventTitle ?? jobs[0].eventTitle
      const venue = order?.venue ?? "Warehouse Workshop"

      const items = jobs
        .flatMap((job) => {
          const subs = job.submissions ?? []
          const corrs = job.correctionRequests ?? []
          const hasReviewableActivity =
            job.status === "Awaiting Verification" ||
            job.status === "Ready to Load" ||
            subs.length > 0 ||
            corrs.length > 0 ||
            job.linkedShiftPhotoIds.length > 0
          if (!hasReviewableActivity) return []

          const status: "Awaiting verification" | "Approved" | "Sent back" =
            job.status === "Awaiting Verification"
              ? "Awaiting verification"
              : job.status === "Ready to Load"
                ? "Approved"
                : "Sent back"

          if (statusFilter && status !== statusFilter) return []
          const reporterName = getReporterName(job, order)
          if (
            q &&
            !`${job.spec.name} ${eventTitle} ${reporterName}`
              .toLowerCase()
              .includes(q)
          ) {
            return []
          }

          const latestIso =
            subs[subs.length - 1]?.submittedAt ??
            corrs[corrs.length - 1]?.requestedAt ??
            job.verifiedAt ??
            job.updatedAt
          const latestTimestamp = Date.parse(latestIso) || 0

          return [
            {
              job,
              status,
              reporterName,
              latestTimestamp,
              latestIso,
              submissionCount: Math.max(
                1,
                subs.length || job.linkedShiftPhotoIds.length,
              ),
              waiting: status === "Awaiting verification",
            },
          ]
        })
        .sort(
          (a, b) =>
            Number(b.waiting) - Number(a.waiting) ||
            (sortOrder === "oldest"
              ? a.latestTimestamp - b.latestTimestamp
              : b.latestTimestamp - a.latestTimestamp),
        )

      if (items.length === 0) continue
      groups.push({
        eventId: eid,
        eventTitle,
        venue,
        eventDate: bounds.eventDate,
        order,
        items,
        waitingCount: items.filter((i) => i.waiting).length,
      })
    }

    return groups.sort(
      (a, b) =>
        Number(b.waitingCount > 0) - Number(a.waitingCount > 0) ||
        a.eventDate.localeCompare(b.eventDate),
    )
  }, [
    effectiveEventFilter,
    orderMap,
    query,
    scopedJobs,
    sortOrder,
    sourceFilter,
    statusFilter,
  ])

  const historyItems = useMemo(() => {
    if (sourceFilter === "Onsite update") return []
    const q = query.trim().toLowerCase()
    const items: {
      id: string
      job: FabricationJob
      eventTitle: string
      status: "Approved" | "Sent back"
      quantityLabel: string
      shortDate: string
      reviewerLine: string
      timestampMs: number
      note?: string
    }[] = []

    for (const job of scopedJobs) {
      if (effectiveEventFilter && job.eventId !== effectiveEventFilter) continue
      const order = orderMap.get(job.eventId)
      const eventTitle = order?.eventTitle ?? job.eventTitle
      const orderedSubs = [...(job.submissions ?? [])].sort(
        (a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt),
      )
      const matchedCorrectionIds = new Set<string>()

      orderedSubs.forEach((sub, idx) => {
        const nextSub = orderedSubs[idx + 1]
        const outcome = getSubmissionOutcome(job, sub, nextSub?.submittedAt)
        if (outcome === "Awaiting verification") return
        if (statusFilter && outcome !== statusFilter) return
        const matchedCorr = findMatchingCorrection(
          job,
          sub,
          nextSub?.submittedAt,
        )
        if (matchedCorr) matchedCorrectionIds.add(matchedCorr.id)

        const verifierName =
          job.approval?.verifiedByName ??
          job.verifiedByName ??
          "Warehouse manager"
        const verifiedIso = job.approval?.verifiedAt ?? job.verifiedAt
        const decisionIso =
          outcome === "Approved"
            ? (verifiedIso ?? sub.submittedAt)
            : (matchedCorr?.requestedAt ?? sub.submittedAt)
        const note =
          outcome === "Approved"
            ? (job.approval?.notes ?? job.verificationNotes)
            : (matchedCorr?.explanation ?? job.correctionNotes)

        if (
          q &&
          !`${job.spec.name} ${eventTitle} ${sub.submittedByName} ${verifierName} ${note ?? ""}`
            .toLowerCase()
            .includes(q)
        ) {
          return
        }

        const dateKey = extractManilaDateKey(sub.submittedAt || decisionIso)
        const countedQty =
          outcome === "Approved" ? job.spec.requestedQty : sub.completedQty

        items.push({
          id: `hist-sub-${sub.id}`,
          job,
          eventTitle,
          status: outcome,
          quantityLabel: `${countedQty} items`,
          shortDate: dateKey ? formatManilaMonthDay(dateKey) : "Date unrecorded",
          reviewerLine:
            outcome === "Approved"
              ? `Approved by ${verifierName} · ${verifiedIso ? fmtStamp(verifiedIso) : "Time not recorded"} · ${countedQty} counted`
              : matchedCorr
                ? `Sent back by ${matchedCorr.requestedByName} · ${fmtStamp(matchedCorr.requestedAt)}`
                : "",
          timestampMs: Date.parse(decisionIso) || 0,
          note: note?.trim() || undefined,
        })
      })

      for (const corr of job.correctionRequests ?? []) {
        if (matchedCorrectionIds.has(corr.id)) continue
        if (statusFilter && statusFilter !== "Sent back") continue
        if (
          q &&
          !`${job.spec.name} ${eventTitle} ${corr.requestedByName} ${corr.explanation}`
            .toLowerCase()
            .includes(q)
        ) {
          continue
        }
        const dateKey = extractManilaDateKey(corr.requestedAt)
        items.push({
          id: `hist-corr-${corr.id}`,
          job,
          eventTitle,
          status: "Sent back",
          quantityLabel: `${job.spec.requestedQty} items`,
          shortDate: dateKey ? formatManilaMonthDay(dateKey) : "Date unrecorded",
          reviewerLine: `Sent back by ${corr.requestedByName} · ${fmtStamp(corr.requestedAt)}`,
          timestampMs: Date.parse(corr.requestedAt) || 0,
          note: corr.explanation?.trim() || undefined,
        })
      }

      if (
        orderedSubs.length === 0 &&
        job.status === "Ready to Load" &&
        (!statusFilter || statusFilter === "Approved")
      ) {
        const verifierName =
          job.approval?.verifiedByName ??
          job.verifiedByName ??
          "Warehouse manager"
        const verifiedIso = job.approval?.verifiedAt ?? job.verifiedAt
        const note = job.approval?.notes ?? job.verificationNotes
        if (
          !q ||
          `${job.spec.name} ${eventTitle} ${verifierName} ${note ?? ""}`
            .toLowerCase()
            .includes(q)
        ) {
          const dateKey = extractManilaDateKey(verifiedIso ?? job.updatedAt)
          items.push({
            id: `hist-job-${job.id}`,
            job,
            eventTitle,
            status: "Approved",
            quantityLabel: `${job.spec.requestedQty} items`,
            shortDate: dateKey
              ? formatManilaMonthDay(dateKey)
              : "Date unrecorded",
            reviewerLine: `Approved by ${verifierName} · ${verifiedIso ? fmtStamp(verifiedIso) : "Time not recorded"} · ${job.spec.requestedQty} counted`,
            timestampMs: Date.parse(verifiedIso ?? job.updatedAt) || 0,
            note: note?.trim() || undefined,
          })
        }
      }
    }

    return items.sort((a, b) =>
      sortOrder === "oldest"
        ? a.timestampMs - b.timestampMs
        : b.timestampMs - a.timestampMs,
    )
  }, [
    effectiveEventFilter,
    orderMap,
    query,
    scopedJobs,
    sortOrder,
    sourceFilter,
    statusFilter,
  ])

  const eventOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const j of state.fabricationJobs) {
      const o = orderMap.get(j.eventId)
      seen.set(j.eventId, o?.eventTitle ?? j.eventTitle)
    }
    return [...seen.entries()].map(([value, label]) => ({ value, label }))
  }, [orderMap, state.fabricationJobs])

  const toggleEvent = (eventId: string) => {
    setExpandedEventIds((cur) =>
      cur.includes(eventId)
        ? cur.filter((id) => id !== eventId)
        : [...cur, eventId],
    )
  }

  const collapseIfClear = (eventId: string, handledJobId: string) => {
    const remainingWaiting = scopedJobs.filter(
      (j) =>
        j.eventId === eventId &&
        j.id !== handledJobId &&
        j.status === "Awaiting Verification",
    ).length
    if (remainingWaiting === 0) {
      setExpandedEventIds((cur) => cur.filter((id) => id !== eventId))
    }
  }

  const detailJob = detailJobId
    ? state.fabricationJobs.find((j) => j.id === detailJobId) ?? null
    : null
  const detailOrder = detailJob ? orderMap.get(detailJob.eventId) : undefined
  const hasActiveFilters = Boolean(
    query.trim() || effectiveEventFilter || statusFilter || sourceFilter,
  )

  return (
    <div className="space-y-5">
      {!embedded && (
        <PageHeader
          crumbs={["Warehouse Operations", "Verification"]}
          title="Verification"
          subtitle="Audit submitted evidence and counted quantities from reporters."
        />
      )}

      <div className="dashboard-surfaces space-y-4">
        <Card className="overflow-hidden">
          {!embedded && (
            <>
              {/* Underline Tabs */}
              <div
                role="tablist"
                aria-label="Verification section"
                className="flex items-center gap-6 border-b border-line px-4 sm:px-5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "Queue"}
                  onClick={() => setTab("Queue")}
                  className={cx(
                    "inline-flex items-center gap-2 border-b-2 py-3.5 text-xs font-semibold transition-colors",
                    tab === "Queue"
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>Queue</span>
                  {stats.waiting > 0 && (
                    <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-elev px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-foreground">
                      {stats.waiting}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "History"}
                  onClick={() => setTab("History")}
                  className={cx(
                    "inline-flex items-center gap-2 border-b-2 py-3.5 text-xs font-semibold transition-colors",
                    tab === "History"
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>History</span>
                </button>
              </div>

              {/* 4 Summary Cards */}
              <dl className="grid grid-cols-2 gap-3 border-b border-line p-4 sm:grid-cols-4 sm:p-5">
                {[
                  { label: "Waiting for checking", value: stats.waiting },
                  { label: "Approved this week", value: stats.approvedThisWeek },
                  { label: "Sent back", value: stats.sentBack },
                  {
                    label: "Events in 2-day check window",
                    value: stats.checkWindow,
                  },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="rounded-xl border border-line bg-elev/25 px-4 py-3.5"
                  >
                    <dt className="text-xs text-muted-foreground">{s.label}</dt>
                    <dd className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
                      {s.value}
                    </dd>
                  </div>
                ))}
              </dl>

              {/* Filter Row */}
              <div className="flex flex-wrap items-center gap-2.5 border-b border-line px-4 py-3 sm:px-5">
                <div className="relative min-w-[200px] max-w-xs flex-1">
                  <Search
                    size={14}
                    aria-hidden
                    className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search assets or events"
                    aria-label="Search verification items"
                    className="h-9! pl-9! text-xs!"
                  />
                </div>

                <div className="w-full sm:w-52">
                  <SelectField
                    label="Filter by event"
                    value={eventFilter}
                    onChange={setEventFilter}
                  >
                    <option value="">All events</option>
                    {eventOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </SelectField>
                </div>

                <div className="w-full sm:w-44">
                  <SelectField
                    label="Filter by status"
                    value={statusFilter}
                    onChange={setStatusFilter}
                  >
                    <option value="">All statuses</option>
                    <option value="Awaiting verification">
                      Waiting for checking
                    </option>
                    <option value="Approved">Approved</option>
                    <option value="Sent back">Sent back</option>
                  </SelectField>
                </div>

                <div className="w-full sm:w-36">
                  <SelectField
                    label="Sort verification updates"
                    value={sortOrder}
                    onChange={(v) => setSortOrder(v as SortOrder)}
                  >
                    <option value="oldest">Oldest first</option>
                    <option value="newest">Newest first</option>
                  </SelectField>
                </div>

                <div className="w-full sm:w-44">
                  <SelectField
                    label="Filter by source"
                    value={sourceFilter}
                    onChange={setSourceFilter}
                  >
                    <option value="">All sources</option>
                    <option value="Production update">Production update</option>
                    <option value="Onsite update">Onsite update</option>
                  </SelectField>
                </div>
              </div>
            </>
          )}

          {/* Tab Body */}
          {embedded ? (
            (() => {
              const items = queueGroups.flatMap((g) => g.items)
              if (items.length === 0) {
                return (
                  <div className="px-6 py-12 text-center">
                    <CheckCircle2
                      size={24}
                      className="mx-auto text-muted-foreground/60"
                      aria-hidden
                    />
                    <p className="mt-2 text-sm font-semibold text-foreground">
                      No verification submissions yet
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Submitted production evidence and verification history for this event will appear here.
                    </p>
                  </div>
                )
              }
              return (
                <div className="divide-y divide-line">
                  {items.map((item) => {
                    const prog = getJobProgressMetrics(item.job)
                    return (
                      <article
                        key={item.job.id}
                        className="grid grid-cols-1 items-center gap-3 px-4 py-3.5 sm:px-5 lg:grid-cols-[minmax(190px,1.6fr)_128px_minmax(156px,1.1fr)_172px_112px_96px]"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-foreground sm:text-sm">
                            {item.job.spec.name}
                          </p>
                        </div>

                        <div className="text-xs font-semibold tabular-nums text-foreground">
                          {prog.verifiedQty} of {prog.requestedQty} approved
                        </div>

                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="grid size-6 shrink-0 place-items-center rounded-full border border-line bg-elev text-[10px] font-semibold text-foreground">
                              {getInitials(item.reporterName)}
                            </span>
                            <span className="truncate text-xs font-medium text-foreground">
                              {item.reporterName}
                            </span>
                          </div>
                          <time className="block text-[11px] text-muted-foreground">
                            {formatShortManilaDateTime(item.latestIso)}
                          </time>
                        </div>

                        <div className="flex items-center lg:justify-start">
                          <StatusDotBadge status={item.status} />
                        </div>

                        <span className="text-xs tabular-nums text-muted-foreground lg:text-right">
                          {item.submissionCount}{" "}
                          {item.submissionCount === 1
                            ? "submission"
                            : "submissions"}
                        </span>

                        <div className="flex items-center lg:justify-end">
                          <Button
                            variant="outline"
                            className="h-8 px-3.5 text-xs"
                            onClick={() => setDetailJobId(item.job.id)}
                          >
                            <Eye size={13} />
                            View
                          </Button>
                        </div>
                      </article>
                    )
                  })}
                </div>
              )
            })()
          ) : tab === "Queue" ? (
            <div className="divide-y divide-line">
              {queueGroups.length === 0 ? (
                <div className="px-6 py-12 text-center">
                  <CheckCircle2
                    size={24}
                    className="mx-auto text-emerald-500/70"
                    aria-hidden
                  />
                  <p className="mt-2 text-sm font-semibold text-foreground">
                    {hasActiveFilters
                      ? "No items match these filters"
                      : "No items waiting"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {hasActiveFilters
                      ? "Try changing the search or filters."
                      : "All submitted items have been reviewed."}
                  </p>
                </div>
              ) : (
                queueGroups.map((group) => {
                  const expanded = expandedEventIds.includes(group.eventId)
                  const tile = formatManilaDateTile(group.eventDate)
                  return (
                    <div key={group.eventId}>
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggleEvent(group.eventId)}
                        className="flex min-h-21 w-full items-center gap-3.5 px-4 py-4 text-left transition-colors hover:bg-elev/30 sm:px-5"
                      >
                        <div className="flex w-11 shrink-0 flex-col items-center rounded-lg border border-line bg-elev/70 py-1.5 text-center">
                          <span className="text-sm font-semibold leading-tight tabular-nums text-foreground">
                            {tile.day}
                          </span>
                          <span className="text-[10px] font-medium text-muted-foreground">
                            {tile.month}
                          </span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-foreground">
                            {group.eventTitle}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {group.venue}
                          </p>
                        </div>
                        <span
                          className={cx(
                            "rounded-full border px-2.5 py-1 text-[11px] font-medium tabular-nums",
                            group.waitingCount > 0
                              ? "border-amber-500/35 bg-amber-500/10 text-amber-300"
                              : "border-line bg-elev text-muted-foreground",
                          )}
                        >
                          {group.waitingCount}{" "}
                          {group.waitingCount === 1 ? "item" : "items"} waiting
                        </span>
                        {expanded ? (
                          <ChevronDown
                            size={16}
                            className="shrink-0 text-muted-foreground"
                          />
                        ) : (
                          <ChevronRight
                            size={16}
                            className="shrink-0 text-muted-foreground"
                          />
                        )}
                      </button>

                      {expanded && (
                        <div className="divide-y divide-line border-t border-line bg-elev/10">
                          {group.items.map((item) => {
                            const prog = getJobProgressMetrics(item.job)
                            return (
                              <article
                                key={item.job.id}
                                className="grid grid-cols-1 items-center gap-3 px-4 py-3.5 sm:px-5 lg:grid-cols-[minmax(190px,1.6fr)_128px_minmax(156px,1.1fr)_172px_112px_96px]"
                              >
                                <div className="min-w-0">
                                  <p className="truncate text-xs font-semibold text-foreground sm:text-sm">
                                    {item.job.spec.name}
                                  </p>
                                </div>

                                <div className="text-xs font-semibold tabular-nums text-foreground">
                                  {prog.verifiedQty} of {prog.requestedQty}{" "}
                                  approved
                                </div>

                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex items-center gap-2">
                                    <span className="grid size-6 shrink-0 place-items-center rounded-full border border-line bg-elev text-[10px] font-semibold text-foreground">
                                      {getInitials(item.reporterName)}
                                    </span>
                                    <span className="truncate text-xs font-medium text-foreground">
                                      {item.reporterName}
                                    </span>
                                  </div>
                                  <time className="block text-[11px] text-muted-foreground">
                                    {formatShortManilaDateTime(item.latestIso)}
                                  </time>
                                </div>

                                <div className="flex items-center lg:justify-start">
                                  <StatusDotBadge status={item.status} />
                                </div>

                                <span className="text-xs tabular-nums text-muted-foreground lg:text-right">
                                  {item.submissionCount}{" "}
                                  {item.submissionCount === 1
                                    ? "submission"
                                    : "submissions"}
                                </span>

                                <div className="flex items-center lg:justify-end">
                                  <Button
                                    className="h-8 px-3.5 text-xs"
                                    onClick={() => setDetailJobId(item.job.id)}
                                  >
                                    <Eye size={13} />
                                    Review
                                  </Button>
                                </div>
                              </article>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          ) : (
            <div className="divide-y divide-line">
              {historyItems.length === 0 ? (
                <div className="px-6 py-12 text-center">
                  <FileQuestion
                    size={24}
                    className="mx-auto text-muted-foreground/60"
                    aria-hidden
                  />
                  <p className="mt-2 text-sm font-semibold text-foreground">
                    No history
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Verification decisions appear here.
                  </p>
                </div>
              ) : (
                historyItems.map((h) => (
                  <article
                    key={h.id}
                    onClick={() => setDetailJobId(h.job.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        setDetailJobId(h.job.id)
                      }
                    }}
                    tabIndex={0}
                    role="button"
                    aria-label={`Inspect verification history for ${h.job.spec.name}`}
                    className="grid cursor-pointer grid-cols-1 items-center gap-3.5 px-4 py-4 transition-colors hover:bg-elev/25 sm:px-5 lg:grid-cols-[auto_minmax(220px,1.3fr)_minmax(240px,1.7fr)_minmax(180px,1.2fr)]"
                  >
                    <span
                      aria-hidden
                      className={cx(
                        "grid size-8 shrink-0 place-items-center rounded-full border",
                        h.status === "Approved"
                          ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-400"
                          : "border-rose-500/30 bg-rose-500/12 text-rose-400",
                      )}
                    >
                      {h.status === "Approved" ? (
                        <CheckCircle2 size={14} />
                      ) : (
                        <AlertTriangle size={14} />
                      )}
                    </span>

                    <div className="min-w-0 space-y-1">
                      <p className="truncate text-xs font-semibold text-foreground sm:text-sm">
                        {h.job.spec.name}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-xs text-muted-foreground">
                          {h.eventTitle}
                        </span>
                        <StatusDotBadge status={h.status} />
                      </div>
                    </div>

                    <div className="space-y-0.5 text-xs text-muted-foreground">
                      <p className="font-medium text-foreground/90">
                        {h.quantityLabel}
                      </p>
                      <time className="block">{h.shortDate}</time>
                      {h.reviewerLine && <p>{h.reviewerLine}</p>}
                    </div>

                    <div>
                      {h.note && (
                        <blockquote className="border-l-2 border-primary/70 pl-3 text-xs text-foreground/90">
                          {h.note}
                        </blockquote>
                      )}
                    </div>
                  </article>
                ))
              )}
            </div>
          )}
        </Card>
      </div>

      {/* Right-Side Review Submissions Drawer (Image 7) */}
      <Drawer
        open={detailJob !== null}
        onClose={() => setDetailJobId(null)}
        collapseSidebar={false}
        title={detailJob?.spec.name ?? ""}
        subtitle={
          detailJob
            ? `${getJobProgressMetrics(detailJob).verifiedQty} of ${detailJob.spec.requestedQty} items approved`
            : undefined
        }
        eyebrow={
          detailJob
            ? `Review submissions — ${detailOrder?.eventTitle ?? detailJob.eventTitle}`
            : undefined
        }
        headerClassName="border-b border-line pb-4"
        headerTextClassName="[&>p:first-child]:text-xs [&>p:first-child]:font-normal [&>p:first-child]:normal-case [&>p:first-child]:tracking-normal"
        titleClassName="mt-1"
        bodyClassName="pt-4 pb-5"
        footerClassName="border-t border-line pt-4"
        footer={
          detailJob ? (
            <div className="flex w-full items-center justify-between gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  const eid = detailJob.eventId
                  const jid = detailJob.id
                  setDetailJobId(null)
                  onNavigate?.("module-production", {
                    eventId: eid,
                    jobId: jid,
                  })
                }}
              >
                <ArrowRight size={14} />
                Open in Production
              </Button>
              <Button variant="ghost" onClick={() => setDetailJobId(null)}>
                Close
              </Button>
            </div>
          ) : undefined
        }
      >
        {detailJob && (
          <VerificationDetailBody
            actor={actor}
            job={detailJob}
            order={detailOrder}
            afterShiftPhotos={state.afterShiftPhotos}
            notify={notify}
            readOnly={embedded}
            onOpenModule={onOpenModule}
            onHandled={() => {
              collapseIfClear(detailJob.eventId, detailJob.id)
              setDetailJobId(null)
            }}
          />
        )}
      </Drawer>
    </div>
  )
}

function getEligibleSubmissionQty(
  job: FabricationJob,
  sub?: VerificationSubmission,
): number {
  const verifiedQty = getJobProgressMetrics(job).verifiedQty
  const remainingNeeded = Math.max(0, job.spec.requestedQty - verifiedQty)
  const fallback = remainingNeeded > 0 ? remainingNeeded : job.spec.requestedQty
  if (!sub) return fallback
  return Math.max(1, Math.min(sub.completedQty, fallback))
}

function shortMigrationFlagMessage(flag: { code: string; message: string }): string {
  switch (flag.code) {
    case "DEMO_ACCOUNT_ASSIGNED":
      return "Demo crew assigned. Confirm actual participants."
    case "LEGACY_APPROVAL_MISSING_EVIDENCE":
      return "Verification evidence is missing. Review before loading sign-off."
    case "LEGACY_EVIDENCE_NO_EXPLICIT_SUBMISSION":
      return "Explicit submission is missing. Review before approval."
    case "UNCONFIRMED_PARTICIPANTS":
      return "Crew participants are unconfirmed. Confirm before approval."
    case "MISSING_CONFIRMED_SCHEDULE":
      return "Confirmed schedule is missing. Set schedule before approval."
    case "UNPARSEABLE_SCHEDULE_TEXT":
      return "Schedule Needs Review. Confirm dates before approval."
    case "AUTO_DESIGNATED_TEAM_LEAD":
      return "Team lead was auto-selected. Confirm team lead."
    case "MIGRATED_CORRECTION_NEEDS_ASSIGNMENT":
      return "Rework assignment is missing. Assign crew before approval."
    default:
      return flag.message
  }
}

function VerificationDetailBody({
  actor,
  job,
  order,
  afterShiftPhotos,
  notify,
  readOnly = false,
  onOpenModule,
  onHandled,
}: {
  actor: OpsActor
  job: FabricationJob
  order: WarehouseOrderRequest | undefined
  afterShiftPhotos: ReturnType<typeof useOperationsStore>["afterShiftPhotos"]
  notify: (text: string) => void
  readOnly?: boolean
  onOpenModule?: () => void
  onHandled: () => void
}) {
  const [photoPreview, setPhotoPreview] = useState<{ photos: string[]; index: number } | null>(null)
  const [copiedHashId, setCopiedHashId] = useState<string | null>(null)
  const approvalTime = job.approval?.verifiedAt ?? job.verifiedAt
  const approvalNote = job.approval?.notes ?? job.verificationNotes

  const orderedAsc = useMemo(
    () =>
      [...(job.submissions ?? [])].sort(
        (a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt),
      ),
    [job.submissions],
  )

  const submissions = useMemo(
    () => [...orderedAsc].reverse(),
    [orderedAsc],
  )

  const latestSub = submissions[0]
  const [countedQuantity, setCountedQuantity] = useState<string>(() =>
    String(getEligibleSubmissionQty(job, latestSub)),
  )

  const candidateResponsible = useMemo(() => {
    const map = new Map<string, { email: string; name: string }>()
    for (const r of (order?.eventRoster ?? []).filter((m) => !m.removedAt)) {
      map.set(r.crewEmail.toLowerCase(), {
        email: r.crewEmail.toLowerCase(),
        name: r.crewName,
      })
    }
    for (const e of job.participantEmails ?? job.assignedCrewEmails) {
      const lower = e.toLowerCase()
      if (!map.has(lower)) map.set(lower, { email: lower, name: e })
    }
    return [...map.values()]
  }, [job.assignedCrewEmails, job.participantEmails, order?.eventRoster])

  const defaultWorkers = useMemo(() => {
    const assigned = (
      job.participantEmails && job.participantEmails.length > 0
        ? job.participantEmails
        : job.assignedCrewEmails
    ).map((e) => e.toLowerCase())
    if (assigned.length > 0) return assigned
    if (job.productionLeadEmail) return [job.productionLeadEmail.toLowerCase()]
    return candidateResponsible[0] ? [candidateResponsible[0].email] : []
  }, [
    candidateResponsible,
    job.assignedCrewEmails,
    job.participantEmails,
    job.productionLeadEmail,
  ])

  const [sendBack, setSendBack] = useState<SendBackDraft>({
    open: false,
    reason: "",
    responsibleWorkers: defaultWorkers,
  })

  useEffect(() => {
    setCountedQuantity(String(getEligibleSubmissionQty(job, latestSub)))
    setSendBack({
      open: false,
      reason: "",
      responsibleWorkers: defaultWorkers,
    })
  }, [defaultWorkers, job, latestSub])

  const linkedPhotos = useMemo(
    () =>
      afterShiftPhotos.filter(
        (p) =>
          p.fabricationJobId === job.id ||
          job.linkedShiftPhotoIds.includes(p.id),
      ),
    [afterShiftPhotos, job.id, job.linkedShiftPhotoIds],
  )

  const unresolvedFlags = (job.migrationReviewFlags ?? []).filter(
    (f) => !f.resolvedAt,
  )
  const blockingApproveFlags = unresolvedFlags.filter(
    (f) =>
      f.blockingActions.includes("approve") ||
      f.blockingActions.includes("loading-signoff"),
  )
  const hasOpenCorrection = (job.correctionRequests ?? []).some(
    (c) => !c.resolvedAt,
  )

  const handleApprove = async () => {
    const res = await approveProductionJobFinishedWork(actor, job.id, {
      checklist: {
        fullQuantityFinished: true,
        matchesClientApprovedSpec: true,
        correctionsResolved: !hasOpenCorrection,
      },
      notes: "",
    })
    notifyMutationResult(
      notify,
      res,
      `Items approved · ${job.spec.name} (${job.spec.requestedQty}) Ready to Load.`,
    )
    if (res.ok && (res as { savedToStorage?: boolean }).savedToStorage !== false) onHandled()
  }

  const handleSendBack = async () => {
    const res = await requestProductionJobCorrections(actor, {
      jobId: job.id,
      explanation: sendBack.reason,
      responsibleCrewEmails: sendBack.responsibleWorkers,
    })
    notifyMutationResult(
      notify,
      res,
      `Sent back · ${job.spec.name} returned for rework.`,
    )
    if (res.ok && (res as { savedToStorage?: boolean }).savedToStorage !== false) onHandled()
  }

  return (
    <div className="space-y-4">
      {blockingApproveFlags.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs text-amber-200"
        >
          <p className="font-semibold">
            Review required before approval
          </p>
          {blockingApproveFlags.map((f) => (
            <p key={f.id} className="mt-1 text-muted-foreground">
              {shortMigrationFlagMessage(f)}
            </p>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-foreground">
          Submission history
        </h3>
        <span className="text-xs tabular-nums text-muted-foreground">
          {submissions.length}{" "}
          {submissions.length === 1 ? "submission" : "submissions"}
        </span>
      </div>

      {submissions.length === 0 ? (
        <div className="space-y-3 rounded-xl border border-line bg-elev/25 p-4 text-xs">
          <p className="text-muted-foreground">
            No structured finished-work submission has been filed for this item
            yet.
          </p>
          {linkedPhotos.length > 0 && (
            <div className="space-y-2">
              <p className="font-semibold text-foreground">
                Linked after-shift photos ({linkedPhotos.length})
              </p>
              <div className="flex flex-wrap gap-2">
                {linkedPhotos.map((p, index) => (
                  <button
                    key={p.id}
                    type="button"
                    aria-label={`View linked evidence photo ${index + 1}`}
                    onClick={() => setPhotoPreview({ photos: linkedPhotos.map((photo) => photo.photoUrl), index })}
                    className="cursor-zoom-in overflow-hidden rounded-lg border border-line focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Visual
                      src={p.photoUrl}
                      label={p.caption || job.spec.name}
                      className="size-20 object-cover"
                    />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {submissions.map((sub, idx) => {
            const ascIdx = orderedAsc.findIndex((s) => s.id === sub.id)
            const nextSub = ascIdx >= 0 ? orderedAsc[ascIdx + 1] : undefined
            const outcome = getSubmissionOutcome(
              job,
              sub,
              nextSub?.submittedAt,
            )
            const matchedCorr = findMatchingCorrection(
              job,
              sub,
              nextSub?.submittedAt,
            )
            const isPending =
              idx === 0 && job.status === "Awaiting Verification"
            const rawPhotos =
              sub.photoUrls.length > 0
                ? sub.photoUrls
                : linkedPhotos.map((p) => p.photoUrl)
            const photos = [...new Set(rawPhotos)].slice(0, 5)

            const submittedQty = sub.completedQty
            const countedVal = Number(countedQuantity)
            const countError = !isPending
              ? ""
              : !countedQuantity.trim()
                ? "Enter the counted quantity."
                : !Number.isInteger(countedVal)
                  ? "Enter a whole number."
                  : countedVal < 1
                    ? "Count must be at least 1."
                    : countedVal > submittedQty
                      ? "Count cannot exceed the submitted quantity."
                      : countedVal < job.spec.requestedQty
                        ? `Full required quantity (${job.spec.requestedQty}) must pass verification together in Lumière. Send back if count is short.`
                        : ""

            const canApprove =
              isPending &&
              !countError &&
              countedVal === job.spec.requestedQty &&
              blockingApproveFlags.length === 0 &&
              !hasOpenCorrection &&
              !order?.warehouseClosed

            return (
              <article
                key={sub.id}
                className={cx(
                  "space-y-3.5 rounded-xl border p-4 text-xs",
                  isPending
                    ? "border-primary/45 bg-elev/30"
                    : "border-line bg-elev/20",
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1.5">
                    <time className="block font-semibold text-foreground">
                      {fmtStamp(sub.submittedAt)}
                    </time>
                    <div className="flex items-center gap-2">
                      <span className="grid size-6 shrink-0 place-items-center rounded-full border border-line bg-card text-[10px] font-semibold text-foreground">
                        {getInitials(sub.submittedByName)}
                      </span>
                      <span className="font-medium text-foreground">
                        {sub.submittedByName}
                      </span>
                    </div>
                  </div>
                  <StatusDotBadge status={outcome} />
                </div>

                {sub.summary && (
                  <p className="border-l-2 border-line pl-2.5 text-foreground/90">
                    &ldquo;{sub.summary}&rdquo;
                  </p>
                )}

                {photos.length > 0 ? (
                  <div
                    className="flex flex-wrap gap-2"
                    aria-label="Submission photos"
                  >
                    {photos.map((src, pIdx) => (
                      <button
                        key={`${src}-${pIdx}`}
                        type="button"
                        aria-label={`View submitted evidence photo ${pIdx + 1}`}
                        onClick={() => setPhotoPreview({ photos, index: pIdx })}
                        className="cursor-zoom-in overflow-hidden rounded-lg border border-line transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <Visual
                          src={src}
                          label={`${job.spec.name} evidence ${pIdx + 1}`}
                          className="size-20 object-cover"
                        />
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground">
                    No progress photos were submitted.
                  </p>
                )}

                {/* Available Media Signature details */}
                <details className="group border-t border-line pt-3.5" open={isPending}>
                  <summary className="cursor-pointer select-none text-xs font-semibold text-foreground">
                    Media signature
                  </summary>
                  {(() => {
                    const integrity = sub.mediaIntegrity
                    const showIntegrity =
                      integrity && !integrity.simulated
                        ? integrity
                        : undefined
                    const hash = showIntegrity?.sha256
                    return (
                      <div className="mt-2 space-y-2 rounded-lg border border-line bg-card/60 p-3 text-[11px]">
                        {hash && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">SHA-256</span>
                            <div className="flex min-w-0 items-center gap-1.5">
                              <code className="truncate font-mono text-[11px] text-foreground">
                                {hash.length > 24
                                  ? `${hash.slice(0, 12)}…${hash.slice(-10)}`
                                  : hash}
                              </code>
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard?.writeText(hash)
                                  setCopiedHashId(sub.id)
                                  notify("SHA-256 copied.")
                                }}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-elev hover:text-foreground"
                              >
                                {copiedHashId === sub.id ? (
                                  <Check size={11} />
                                ) : (
                                  <Copy size={11} />
                                )}
                                {copiedHashId === sub.id ? "Copied" : "Copy"}
                              </button>
                            </div>
                          </div>
                        )}
                        {showIntegrity?.capturedAt && (
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-muted-foreground">
                              Captured
                            </span>
                            <span className="font-medium tabular-nums text-foreground">
                              {fmtStamp(showIntegrity.capturedAt)}
                            </span>
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-muted-foreground">Submitted</span>
                          <span className="font-medium tabular-nums text-foreground">
                            {fmtStamp(sub.submittedAt)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-muted-foreground">
                            Evidence attached
                          </span>
                          <span className="font-medium tabular-nums text-foreground">
                            {photos.length}{" "}
                            {photos.length === 1 ? "photo" : "photos"}
                          </span>
                        </div>
                        {(showIntegrity?.signatureStatus === "match" ||
                          showIntegrity?.signatureStatus === "mismatch") && (
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-muted-foreground">
                                Media signature
                              </span>
                              {showIntegrity.signatureStatus === "match" ? (
                                <span className="font-semibold text-emerald-500 dark:text-emerald-400">
                                  Signature matches
                                </span>
                              ) : (
                                <span className="font-semibold text-rose-500 dark:text-rose-400">
                                  Signature mismatch
                                </span>
                              )}
                            </div>
                          )}
                      </div>
                    )
                  })()}
                </details>

                {isPending && readOnly && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3.5 text-xs">
                    <span className="text-muted-foreground">
                      Read-only in Events view. Approve or send back in Verification.
                    </span>
                    {onOpenModule && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={onOpenModule}
                      >
                        Open in Verification
                      </Button>
                    )}
                  </div>
                )}

                {isPending && !readOnly && (
                  <div className="space-y-3 border-t border-line pt-3.5">
                    <p className="font-semibold text-foreground">
                      Submitted by reporter: {submittedQty}
                    </p>

                    <div className="space-y-1.5">
                      <label
                        htmlFor={`counted-qty-${sub.id}`}
                        className="block text-xs font-semibold text-foreground"
                      >
                        Counted quantity
                      </label>
                      <Input
                        id={`counted-qty-${sub.id}`}
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={Math.max(1, submittedQty)}
                        step={1}
                        value={countedQuantity}
                        aria-invalid={Boolean(countError)}
                        aria-describedby={
                          countError ? `count-error-${sub.id}` : undefined
                        }
                        onChange={(e) => setCountedQuantity(e.target.value)}
                        className="h-9! w-28! text-xs! tabular-nums"
                      />
                      {countError && (
                        <p
                          id={`count-error-${sub.id}`}
                          role="alert"
                          className="text-[11px] text-amber-300"
                        >
                          {countError}
                        </p>
                      )}
                      {hasOpenCorrection && (
                        <p role="alert" className="text-[11px] text-rose-300">
                          An open correction request must be resolved by a
                          fresh submission before approval.
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="danger"
                        disabled={Boolean(order?.warehouseClosed)}
                        className="disabled:cursor-not-allowed disabled:border disabled:border-danger/30 disabled:bg-danger/15 disabled:text-foreground/45 disabled:opacity-100"
                        onClick={() =>
                          setSendBack((prev) => ({
                            ...prev,
                            open: !prev.open,
                          }))
                        }
                      >
                        <AlertTriangle size={14} />
                        Send back
                      </Button>
                      <Button
                        type="button"
                        aria-label="Approve Finished Work"
                        title="Approve finished work when counted items match client-approved specifications."
                        disabled={!canApprove}
                        className="bg-success! text-white! hover:brightness-110 disabled:cursor-not-allowed disabled:border disabled:border-success/30 disabled:bg-success/15! disabled:text-foreground/45! disabled:opacity-100"
                        onClick={handleApprove}
                      >
                        <CheckCircle2 size={14} />
                        Approve
                      </Button>
                    </div>

                    <p className="text-[11px] text-muted-foreground">
                      If the count or evidence looks wrong, send it back with a
                      reason.
                    </p>

                    {sendBack.open && (
                      <div className="space-y-3 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3.5">
                        <Field label="Reason">
                          <textarea
                            className={textareaCls}
                            rows={2}
                            value={sendBack.reason}
                            onChange={(e) =>
                              setSendBack((prev) => ({
                                ...prev,
                                reason: e.target.value,
                              }))
                            }
                            placeholder="Explain what needs to be reviewed again..."
                          />
                          {!sendBack.reason.trim() && (
                            <span className="mt-1 block text-[11px] text-muted-foreground">
                              A reason is required before sending back.
                            </span>
                          )}
                        </Field>

                        <div className="space-y-1.5">
                          <p className="text-[11px] font-semibold text-foreground">
                            Responsible crew
                          </p>
                          {candidateResponsible.length === 0 ? (
                            <p className="text-[11px] text-rose-300">
                              Assign Ground Crew members to the event roster in
                              Crew &amp; Scheduling first.
                            </p>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {candidateResponsible.map((m) => {
                                const checked =
                                  sendBack.responsibleWorkers.includes(m.email)
                                return (
                                  <label
                                    key={m.email}
                                    className="inline-flex items-center gap-1.5 rounded-md border border-line bg-card px-2 py-1 text-[11px]"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={(e) =>
                                        setSendBack((prev) => ({
                                          ...prev,
                                          responsibleWorkers: e.target.checked
                                            ? [
                                              ...prev.responsibleWorkers,
                                              m.email,
                                            ]
                                            : prev.responsibleWorkers.filter(
                                              (x) => x !== m.email,
                                            ),
                                        }))
                                      }
                                    />
                                    <span>{m.name}</span>
                                  </label>
                                )
                              })}
                            </div>
                          )}
                        </div>

                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() =>
                              setSendBack((prev) => ({ ...prev, open: false }))
                            }
                          >
                            Cancel
                          </Button>
                          <Button
                            type="button"
                            variant="danger"
                            disabled={
                              !sendBack.reason.trim() ||
                              sendBack.responsibleWorkers.length === 0
                            }
                            onClick={handleSendBack}
                          >
                            <Send size={13} />
                            Send back
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {!isPending && outcome === "Approved" && (
                  <div className="flex items-start gap-3 border-t border-line pt-3">
                    <span className="mt-1 size-2 shrink-0 rounded-full bg-success/75" aria-hidden="true" />
                    <div className="min-w-0 space-y-2.5">
                      <div className="space-y-0.5">
                        <p className="font-semibold text-foreground">
                          {approvalTime ? <time dateTime={approvalTime}>{fmtStamp(approvalTime)}</time> : "Time not recorded"}
                        </p>
                        <p className="text-muted-foreground">
                          Approved by{" "}
                          <strong className="font-medium text-foreground">
                            {job.approval?.verifiedByName ?? job.verifiedByName ?? "Warehouse manager"}
                          </strong>
                        </p>
                      </div>
                      {approvalNote && <p className="text-foreground">{approvalNote}</p>}
                      <p className="text-muted-foreground">
                        <strong className="font-semibold text-foreground">{job.spec.requestedQty}</strong>{" "}
                        {job.spec.requestedQty === 1 ? "item" : "items"} counted and cleared
                      </p>
                    </div>
                  </div>
                )}

                {!isPending && outcome === "Sent back" && (
                  <div className="border-t border-line pt-2.5 text-muted-foreground">
                    <p>
                      Sent back by{" "}
                      {matchedCorr?.requestedByName ?? "Warehouse manager"} ·{" "}
                      {matchedCorr?.requestedAt
                        ? fmtStamp(matchedCorr.requestedAt)
                        : "decision time not recorded"}{" "}
                      · no quantity counted
                    </p>
                    {(matchedCorr?.explanation || job.correctionNotes) && (
                      <p className="mt-1">
                        Reason:{" "}
                        {matchedCorr?.explanation ?? job.correctionNotes}
                      </p>
                    )}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}

      {photoPreview && (
        <FullscreenPhotoViewer
          photos={photoPreview.photos}
          index={photoPreview.index}
          label={`${job.spec.name} · Evidence photo`}
          downloadPrefix="verification-evidence"
          onIndexChange={(index) => setPhotoPreview({ ...photoPreview, index })}
          onClose={() => setPhotoPreview(null)}
        />
      )}
    </div>
  )
}
