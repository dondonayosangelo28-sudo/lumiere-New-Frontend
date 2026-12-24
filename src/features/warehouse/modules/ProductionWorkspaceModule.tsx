import { useEffect, useMemo, useState } from "react"
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Clock3,
  ExternalLink,
  Flag,
  Info,
  Search,
  SlidersHorizontal,
  Star,
} from "lucide-react"
import Drawer from "../../../components/overlay/Drawer"
import DatePicker from "../../../components/ui/DatePicker"
import Tooltip from "../../../components/ui/Tooltip"
import {
  Badge,
  Button,
  Card,
  Input,
  PageHeader,
  Segmented,
  cx,
} from "../../../components/ui/ui"
import {
  useOperationsStore,
  type FabricationJob,
  type OperationsNavigationContext,
  type OpsActor,
  type WarehouseOrderRequest,
} from "../../../operations/store"
import { TabBar, Visual, fmtStamp } from "../../event-manager/shared"
import {
  formatManilaMonthDay,
  getInitials,
  getManilaTodayKey,
  shiftManilaDateKey,
} from "./crewSchedulingUtils"
import {
  ASSET_STATUS_LABELS,
  doesJobNeedUpdate,
  getAssetStatusTone,
  getEventCrewDisplayStatus,
  getEventProductionBounds,
  getEventTeamCapacitySize,
  getEventWeightedProgress,
  getExpectedProgress,
  getJobLaborMetrics,
  getJobProgressMetrics,
  getJobSubmissionHistory,
  getV0AssetStatus,
  isJobBehindSchedule,
  manilaDaysBetween,
  type V0AssetStatus,
} from "./productionHelpers"

type ScopeMode = "By event" | "All items"
type PeriodMode = "2-week" | "month"

const STATUS_FILTERS: {
  value: "All" | V0AssetStatus
  label: string
  dotClass: string
}[] = [
    { value: "All", label: "All", dotClass: "bg-amber-300" },
    {
      value: "Unscheduled",
      label: ASSET_STATUS_LABELS.Unscheduled,
      dotClass: "bg-muted-foreground/60",
    },
    {
      value: "In production",
      label: ASSET_STATUS_LABELS["In production"],
      dotClass: "bg-amber-400",
    },
    {
      value: "Awaiting verification",
      label: ASSET_STATUS_LABELS["Awaiting verification"],
      dotClass: "bg-sky-400",
    },
    {
      value: "Rework",
      label: ASSET_STATUS_LABELS.Rework,
      dotClass: "bg-rose-400",
    },
    {
      value: "Verified",
      label: ASSET_STATUS_LABELS.Verified,
      dotClass: "bg-emerald-400",
    },
  ]

const EVENT_ACCENTS = [
  "border-amber-400/50 text-amber-300",
  "border-sky-400/50 text-sky-300",
  "border-violet-400/50 text-violet-300",
  "border-emerald-400/50 text-emerald-300",
  "border-rose-400/50 text-rose-300",
]

function isManilaWeekend(dateKey: string): boolean {
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  const dow = d.getUTCDay()
  return dow === 0 || dow === 6
}

function getDayHeaderParts(dateKey: string): {
  weekday: string
  dayNum: string
  monthYear: string
} {
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  return {
    weekday: new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      weekday: "short",
    })
      .format(d)
      .slice(0, 3),
    dayNum: new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      day: "numeric",
    }).format(d),
    monthYear: new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      month: "long",
      year: "numeric",
    }).format(d),
  }
}

type EventBundle = {
  eventId: string
  eventName: string
  venue: string
  order: WarehouseOrderRequest | undefined
  jobs: FabricationJob[]
  bounds: ReturnType<typeof getEventProductionBounds>
  crewStatus: ReturnType<typeof getEventCrewDisplayStatus>
  weightedProgress: { submitted: number; verified: number }
  totalEventHours: number
  teamCapacitySize: number
  accentClass: string
}

export default function ProductionWorkspaceModule({
  actor: _actor,
  initialEventId,
  initialJobId,
  embedded = false,
  onNavigate,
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
  const todayKey = getManilaTodayKey()

  const [scope, setScope] = useState<ScopeMode>("By event")
  const [statusFilter, setStatusFilter] = useState<"All" | V0AssetStatus>("All")
  const [query, setQuery] = useState("")
  const [period, setPeriod] = useState<PeriodMode>("2-week")
  const [offset, setOffset] = useState(0)
  const [expandedIds, setExpandedIds] = useState<string[]>(() =>
    initialEventId ? [initialEventId] : [],
  )
  const [capacityOpen, setCapacityOpen] = useState(false)
  const [detailJobId, setDetailJobId] = useState<string | null>(
    () => initialJobId || null,
  )

  useEffect(() => {
    if (initialEventId) {
      setExpandedIds((prev) =>
        prev.includes(initialEventId) ? prev : [...prev, initialEventId],
      )
    }
    if (embedded) {
      setDetailJobId(initialJobId || null)
      setQuery("")
      setStatusFilter("All")
      setCapacityOpen(false)
    }
  }, [embedded, initialEventId, initialJobId])

  useEffect(() => {
    if (initialJobId) {
      setDetailJobId(initialJobId)
    }
  }, [initialJobId])

  const dayCount = period === "2-week" ? 14 : 30
  const startDayKey = useMemo(
    () => shiftManilaDateKey(todayKey, offset),
    [offset, todayKey],
  )
  const dayKeys = useMemo(
    () =>
      Array.from({ length: dayCount }, (_, i) =>
        shiftManilaDateKey(startDayKey, i),
      ),
    [dayCount, startDayKey],
  )

  const monthGroups = useMemo(() => {
    const groups: { label: string; count: number }[] = []
    for (const dk of dayKeys) {
      const label = getDayHeaderParts(dk).monthYear
      const last = groups[groups.length - 1]
      if (last?.label === label) last.count += 1
      else groups.push({ label, count: 1 })
    }
    return groups
  }, [dayKeys])

  const orderMap = useMemo(
    () => new Map(state.orderRequests.map((o) => [o.eventId, o])),
    [state.orderRequests],
  )

  const eventBundles = useMemo<EventBundle[]>(() => {
    const jobsByEvent = new Map<string, FabricationJob[]>()
    for (const job of state.fabricationJobs) {
      if (embedded && (!initialEventId || job.eventId !== initialEventId)) {
        continue
      }
      const arr = jobsByEvent.get(job.eventId) ?? []
      arr.push(job)
      jobsByEvent.set(job.eventId, arr)
    }

    const orderedEventIds = new Set<string>()
    for (const o of state.orderRequests) {
      if (embedded && (!initialEventId || o.eventId !== initialEventId)) {
        continue
      }
      if (jobsByEvent.has(o.eventId)) orderedEventIds.add(o.eventId)
    }
    for (const eid of jobsByEvent.keys()) orderedEventIds.add(eid)

    let idx = 0
    const bundles: EventBundle[] = []
    for (const eid of orderedEventIds) {
      const jobs = jobsByEvent.get(eid) ?? []
      if (jobs.length === 0) continue
      const order = orderMap.get(eid)
      const bounds = getEventProductionBounds(order, jobs)
      const crewStatus = getEventCrewDisplayStatus(order, jobs)
      const weightedProgress = getEventWeightedProgress(jobs, bounds.days)
      const totalEventHours = jobs.reduce(
        (sum, j) => sum + getJobLaborMetrics(j, bounds.days).totalHours,
        0,
      )
      const teamCapacitySize = getEventTeamCapacitySize(
        order,
        jobs,
        bounds.days,
      )
      bundles.push({
        eventId: eid,
        eventName: order?.eventTitle ?? jobs[0].eventTitle,
        venue: order?.venue ?? "Warehouse Workshop",
        order,
        jobs,
        bounds,
        crewStatus,
        weightedProgress,
        totalEventHours,
        teamCapacitySize,
        accentClass: EVENT_ACCENTS[idx % EVENT_ACCENTS.length],
      })
      idx += 1
    }
    return bundles
  }, [embedded, initialEventId, orderMap, state.fabricationJobs, state.orderRequests])

  const allScopedJobs = useMemo(
    () => eventBundles.flatMap((b) => b.jobs),
    [eventBundles],
  )

  const statusCounts = useMemo(() => {
    const counts: Record<"All" | V0AssetStatus, number> = {
      All: allScopedJobs.length,
      Unscheduled: 0,
      "In production": 0,
      "Awaiting verification": 0,
      Rework: 0,
      Verified: 0,
    }
    for (const job of allScopedJobs) {
      counts[getV0AssetStatus(job)] += 1
    }
    return counts
  }, [allScopedJobs])

  const filteredBundles = useMemo(() => {
    if (embedded) return eventBundles
    const q = query.trim().toLowerCase()
    return eventBundles
      .map((bundle) => {
        const matchesEvent =
          !q ||
          `${bundle.eventName} ${bundle.venue}`.toLowerCase().includes(q)
        const jobs = bundle.jobs.filter((job) => {
          const st = getV0AssetStatus(job)
          if (statusFilter !== "All" && st !== statusFilter) return false
          if (!q) return true
          return (
            matchesEvent ||
            job.spec.name.toLowerCase().includes(q) ||
            job.id.toLowerCase().includes(q)
          )
        })
        return { ...bundle, jobs }
      })
      .filter((b) => b.jobs.length > 0)
  }, [embedded, eventBundles, query, statusFilter])

  const sortedFlatJobs = useMemo(() => {
    const flat = filteredBundles.flatMap((bundle) =>
      bundle.jobs.map((job) => ({ bundle, job })),
    )
    return flat.sort((a, b) =>
      a.bundle.bounds.deadlineDate.localeCompare(b.bundle.bounds.deadlineDate),
    )
  }, [filteredBundles])

  const dailyCapacity = useMemo(() => {
    return dayKeys.map((dk) => {
      const activeBundles = eventBundles.filter((b) => {
        const hasPlan =
          b.bounds.hasConfirmedPlan ||
          b.jobs.some(
            (j) =>
              (j.participantEmails?.length ?? j.assignedCrewEmails.length) > 0,
          )
        return (
          hasPlan &&
          b.bounds.startDate &&
          b.bounds.startDate <= dk &&
          b.bounds.deadlineDate >= dk
        )
      })
      const needed = activeBundles.reduce(
        (sum, b) => sum + b.totalEventHours / Math.max(1, b.bounds.days),
        0,
      )
      const capacity = activeBundles.reduce(
        (sum, b) => sum + b.teamCapacitySize * 8,
        0,
      )
      const activeCrewEmails = new Set<string>()
      for (const b of activeBundles) {
        if (!b.bounds.hasConfirmedPlan) continue
        for (const j of b.jobs) {
          for (const email of j.participantEmails ?? j.assignedCrewEmails) {
            activeCrewEmails.add(email.toLowerCase())
          }
        }
      }
      return {
        dateKey: dk,
        needed,
        capacity,
        overloaded: needed > capacity,
        overBy: Math.max(0, needed - capacity),
        peopleAssigned: activeCrewEmails.size,
      }
    })
  }, [dayKeys, eventBundles])

  const overloadedDays = dailyCapacity.filter((d) => d.overloaded)
  const overloadMessage = useMemo(() => {
    if (overloadedDays.length === 0) return ""
    const labels = overloadedDays.map((d) => formatManilaMonthDay(d.dateKey))
    if (labels.length > 3) {
      return `Crew is overloaded on ${overloadedDays.length} days between ${labels[0]} and ${labels[labels.length - 1]}.`
    }
    if (labels.length === 1) return `Crew is overloaded on ${labels[0]}.`
    if (labels.length === 2) {
      return `Crew is overloaded on ${labels[0]} and ${labels[1]}.`
    }
    return `Crew is overloaded on ${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}.`
  }, [overloadedDays])

  const totalNeedHours = useMemo(
    () => eventBundles.reduce((sum, b) => sum + b.totalEventHours, 0),
    [eventBundles],
  )

  const getBarBounds = (
    startDate: string | null,
    receivedDate: string,
    deadlineDate: string,
  ) => {
    const startKey = startDate ?? receivedDate
    const rawStart = manilaDaysBetween(dayKeys[0], startKey)
    const rawEnd = Math.max(
      rawStart + 1,
      manilaDaysBetween(dayKeys[0], deadlineDate) + 1,
    )
    const visibleStart = Math.max(0, rawStart)
    const visibleEnd = Math.min(dayCount, rawEnd)
    const isVisible = visibleEnd > visibleStart
    const span = isVisible ? visibleEnd - visibleStart : 0
    const leftNum = (visibleStart / dayCount) * 100
    const widthNum = (span / dayCount) * 100
    return {
      isVisible,
      clippedLeft: rawStart < 0,
      clippedRight: rawEnd > dayCount,
      leftNum,
      widthNum,
      rightNum: leftNum + widthNum,
      leftPct: `${leftNum}%`,
      widthPct: `${widthNum}%`,
    }
  }

  const toggleExpand = (eventId: string) => {
    setExpandedIds((prev) =>
      prev.includes(eventId)
        ? prev.filter((id) => id !== eventId)
        : [...prev, eventId],
    )
  }

  const rangeLabel = `Showing ${formatManilaMonthDay(dayKeys[0])} to ${formatManilaMonthDay(dayKeys[dayKeys.length - 1])}`

  const detailBundle = detailJobId
    ? eventBundles.find((b) => b.jobs.some((j) => j.id === detailJobId))
    : undefined
  const detailJob = detailBundle?.jobs.find((j) => j.id === detailJobId)

  const timelineMinWidth = 300 + dayCount * 38

  return (
    <div className="space-y-4">
      {!embedded && (
        <PageHeader
          crumbs={["Warehouse Operations", "Production & Fabrication"]}
          title="Production & Fabrication"
          subtitle="Gantt timeline of customized asset builds and workshop capacity."
        />
      )}

      {!embedded && (
        <>
          {/* Two-Row Toolbar */}
          <div className="dashboard-surfaces">
            <Card className="w-full overflow-hidden">
              {/* Row 1: By event / All items, Search, Crew capacity */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                <TabBar
                  label="Production view scope"
                  idPrefix="wh-prod-scope"
                  value={scope}
                  onChange={setScope}
                  className="mb-0! shrink-0"
                  tabs={[
                    { key: "By event", label: "By Event" },
                    { key: "All items", label: "All Items" },
                  ]}
                />

                <div className="ml-auto flex w-full flex-wrap items-center justify-end gap-3 sm:w-auto">
                  <div className="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
                    <Search
                      size={14}
                      aria-hidden
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search events or assets"
                      aria-label="Search production jobs"
                      className="h-9! pl-9! text-xs!"
                    />
                  </div>

                  <Button
                    variant="outline"
                    className="h-9 shrink-0 whitespace-nowrap px-3.5 text-xs"
                    onClick={() => setCapacityOpen(true)}
                  >
                    <SlidersHorizontal size={14} />
                    Crew capacity
                  </Button>
                </div>
              </div>

              <div className="mx-4 border-t border-line" />

              {/* Row 2: Previous, Today, Next, Date Range, 2 weeks / Month */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label="Previous date range"
                      onClick={() => setOffset((v) => v - dayCount)}
                      className="grid size-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-elev hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      <ArrowLeft size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setOffset(0)}
                      className="whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-elev focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      Today
                    </button>
                    <button
                      type="button"
                      aria-label="Next date range"
                      onClick={() => setOffset((v) => v + dayCount)}
                      className="grid size-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-elev hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      <ArrowRight size={14} />
                    </button>
                  </div>

                  <div className="relative flex shrink-0 items-center">
                    <DatePicker
                      aria-label="Jump to a date"
                      value={dayKeys[0]}
                      today={todayKey}
                      onChange={(nextDate) => {
                        if (nextDate) {
                          setOffset(manilaDaysBetween(todayKey, nextDate))
                        }
                      }}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-left transition-colors hover:bg-elev focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      <strong className="text-xs font-semibold text-foreground">
                        {rangeLabel}
                      </strong>
                      <span className="text-xs text-muted-foreground">
                        · {period === "2-week" ? "2-week view" : "1-month view"}
                      </span>
                    </DatePicker>
                  </div>
                </div>

                <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2.5">
                  <Segmented
                    compact
                    value={period}
                    onChange={(val) => {
                      setPeriod(val)
                      setOffset(0)
                    }}
                    options={[
                      { value: "2-week", label: "2 weeks" },
                      { value: "month", label: "Month" },
                    ]}
                  />
                </div>
              </div>
            </Card>
          </div>

          {/* Status Filter Chips (above timeline) */}
          <div
            role="group"
            aria-label="Filter customized assets by status"
            className="flex flex-wrap items-center gap-2"
          >
            {STATUS_FILTERS.map((f) => {
              const count = statusCounts[f.value]
              const active = statusFilter === f.value
              return (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    setStatusFilter((cur) =>
                      f.value === "All" || cur === f.value ? "All" : f.value,
                    )
                  }
                  className={cx(
                    "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    active
                      ? "border-amber-400/50 bg-elev text-foreground ring-1 ring-amber-400/30"
                      : count === 0
                        ? "border-line/60 bg-card/50 text-muted-foreground/60 hover:text-foreground"
                        : "border-line bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span
                    aria-hidden
                    className={cx("size-2 rounded-full", f.dotClass)}
                  />
                  <span>{f.label}</span>
                  <strong className="font-semibold tabular-nums text-foreground">
                    {count}
                  </strong>
                </button>
              )
            })}
            {(statusFilter !== "All" || query.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter("All")
                  setQuery("")
                }}
                className="text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                Clear filters
              </button>
            )}
          </div>
        </>
      )}

      {/* Gantt Timeline Panel */}
      <div
        id="wh-prod-scope-panel"
        role="tabpanel"
        aria-labelledby={`wh-prod-scope-tab-${scope}`}
        className="dashboard-surfaces"
      >
        <Card className="overflow-hidden">
          {/* Legend inside timeline panel */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line px-4 py-3 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-5">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-3.5 rounded-full bg-emerald-400/85" />
                Approved
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-3.5 rounded-full bg-amber-300/85" />
                Finished - waiting for checking
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-3.5 rounded-full border border-dashed border-muted-foreground/60" />
                Not done yet
              </span>
              <span
                className="inline-flex items-center gap-1.5"
                title={`Today, ${formatManilaMonthDay(todayKey)}`}
              >
                <span className="h-3 w-0.5 bg-foreground/70" />
                Today
              </span>
              <span
                className="inline-flex items-center gap-1.5"
                title="Production deadline (Event date minus 2 days)"
              >
                <Flag size={12} className="text-amber-300" aria-hidden />
                Production deadline
              </span>
              <span
                className="inline-flex items-center gap-1.5"
                title="Event day"
              >
                <Star size={12} className="text-emerald-400" aria-hidden />
                Event day
              </span>
            </div>
            {embedded && (
              <div className="ml-auto shrink-0">
                <Segmented
                  compact
                  value={period}
                  onChange={(val) => {
                    setPeriod(val)
                    setOffset(0)
                  }}
                  options={[
                    { value: "2-week", label: "2 weeks" },
                    { value: "month", label: "Month" },
                  ]}
                />
              </div>
            )}
          </div>

          {/* Overload Alert */}
          {overloadedDays.length > 0 && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs"
            >
              <div className="flex items-center gap-2 text-amber-200">
                <AlertTriangle size={14} className="shrink-0 text-amber-400" />
                <span>{overloadMessage}</span>
              </div>
              <Button
                variant="outline"
                className="h-7 px-2.5 text-xs"
                onClick={() => setCapacityOpen(true)}
              >
                View in Crew capacity
              </Button>
            </div>
          )}

          {/* Timeline Grid */}
          {filteredBundles.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <Search
                size={24}
                className="mx-auto text-muted-foreground/60"
                aria-hidden
              />
              <p className="mt-2 text-sm font-semibold text-foreground">
                {embedded
                  ? "No production jobs for this event"
                  : statusFilter !== "All" && statusCounts[statusFilter] === 0
                    ? "No items with this status"
                    : "No production jobs found"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {embedded
                  ? "Custom fabrication jobs for this event will appear here."
                  : statusFilter !== "All" && statusCounts[statusFilter] === 0
                    ? "Choose another status to see items."
                    : "Clear your search and try again."}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <div style={{ minWidth: `${timelineMinWidth}px` }}>
                {/* Header */}
                <div className="border-b border-line bg-elev/20">
                  {/* Month Row */}
                  <div
                    className="grid border-b border-line/60 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
                    style={{
                      gridTemplateColumns: `300px repeat(${dayCount}, minmax(38px, 1fr))`,
                    }}
                  >
                    <div className="sticky left-0 z-30 border-r border-line bg-card px-4 py-1.5 dark:bg-[#141414]">
                      MONTH
                    </div>
                    <div
                      className="relative z-0 isolate grid"
                      style={{
                        gridColumn: `2 / span ${dayCount}`,
                        gridTemplateColumns: `repeat(${dayCount}, minmax(38px, 1fr))`,
                      }}
                    >
                      {monthGroups.map((g) => (
                        <div
                          key={g.label}
                          className="border-r border-line/50 px-2.5 py-1.5 text-foreground"
                          style={{ gridColumn: `span ${g.count}` }}
                        >
                          {g.label}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Day Row */}
                  <div
                    className="grid text-[10px] text-muted-foreground"
                    style={{
                      gridTemplateColumns: `300px repeat(${dayCount}, minmax(38px, 1fr))`,
                    }}
                  >
                    <div className="sticky left-0 z-30 flex items-center border-r border-line bg-card px-4 py-2.5 text-xs font-medium text-muted-foreground dark:bg-[#141414]">
                      Event and items
                    </div>
                    <div
                      className="relative z-0 isolate grid"
                      style={{
                        gridColumn: `2 / span ${dayCount}`,
                        gridTemplateColumns: `repeat(${dayCount}, minmax(38px, 1fr))`,
                      }}
                    >
                      {dailyCapacity.map((day) => {
                        const parts = getDayHeaderParts(day.dateKey)
                        const isToday = day.dateKey === todayKey
                        const weekend = isManilaWeekend(day.dateKey)
                        return (
                          <div
                            key={day.dateKey}
                            className={cx(
                              "flex flex-col items-center justify-center border-r border-line/40 py-2 text-center",
                              isToday
                                ? "bg-amber-500/15 text-foreground"
                                : weekend && "bg-fg/[0.02]",
                            )}
                          >
                            <span>{parts.weekday}</span>
                            <strong className="mt-0.5 text-xs font-semibold tabular-nums text-foreground">
                              {parts.dayNum}
                            </strong>
                            {isToday && (
                              <span className="mt-0.5 rounded-full bg-amber-500/25 px-1.5 text-[9px] font-semibold text-amber-200">
                                Today
                              </span>
                            )}
                            {day.overloaded && (
                              <span
                                title="Crew overloaded this day"
                                aria-label="Crew overloaded this day"
                                className="mt-0.5 size-1.5 rounded-full bg-rose-500"
                              />
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </div>

                {/* Body */}
                <div className="divide-y divide-line">
                  {!embedded && scope === "By event"
                    ? filteredBundles.map((bundle) => {
                      const isOpen = expandedIds.includes(bundle.eventId)
                      const totalPieces = bundle.jobs.reduce(
                        (n, j) => n + j.spec.requestedQty,
                        0,
                      )
                      const bar = getBarBounds(
                        bundle.bounds.startDate,
                        bundle.bounds.receivedDate,
                        bundle.bounds.deadlineDate,
                      )
                      const isScheduled =
                        bundle.bounds.hasConfirmedPlan ||
                        bundle.jobs.some(
                          (j) =>
                            (j.participantEmails?.length ??
                              j.assignedCrewEmails.length) > 0,
                        )
                      const todayIdx = manilaDaysBetween(dayKeys[0], todayKey)
                      const deadlineIdx = manilaDaysBetween(
                        dayKeys[0],
                        bundle.bounds.deadlineDate,
                      )
                      const eventIdx = manilaDaysBetween(
                        dayKeys[0],
                        bundle.bounds.eventDate,
                      )
                      const labelOutsideRight = bar.isVisible && bar.rightNum <= 76
                      const labelOutsideLeft =
                        bar.isVisible && !labelOutsideRight && bar.widthNum < 28
                      const labelInside =
                        bar.isVisible && !labelOutsideRight && !labelOutsideLeft
                      const eventBarLabel = `${bundle.weightedProgress.submitted}% finished · ${bundle.weightedProgress.verified}% approved`

                      return (
                        <div
                          key={bundle.eventId}
                          className="divide-y divide-line/60"
                        >
                          {/* Event Summary Row */}
                          <div
                            className="grid items-stretch hover:bg-elev/20"
                            style={{
                              gridTemplateColumns: `300px repeat(${dayCount}, minmax(38px, 1fr))`,
                            }}
                          >
                            <div className="sticky left-0 z-30 flex items-start gap-2 border-r border-line bg-card px-3 py-3.5 dark:bg-[#0e0e0e]">
                              <button
                                type="button"
                                aria-label={`${isOpen ? "Collapse" : "Expand"} ${bundle.eventName}`}
                                onClick={() => toggleExpand(bundle.eventId)}
                                className="mt-0.5 grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-elev hover:text-foreground"
                              >
                                {isOpen ? (
                                  <ChevronDown size={14} />
                                ) : (
                                  <ChevronRight size={14} />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleExpand(bundle.eventId)}
                                className="min-w-0 flex-1 text-left"
                              >
                                <p className="truncate text-sm font-semibold text-foreground">
                                  {bundle.eventName}
                                </p>
                                <p className="mt-0.5 text-[11px] text-muted-foreground">
                                  {bundle.jobs.length} customized{" "}
                                  {bundle.jobs.length === 1
                                    ? "asset"
                                    : "assets"}{" "}
                                  · {totalPieces} pieces
                                </p>
                                <div className="mt-1.5">
                                  <Badge tone={bundle.crewStatus.tone}>
                                    {bundle.crewStatus.label}
                                  </Badge>
                                </div>
                              </button>
                            </div>

                            <div
                              onClick={() => toggleExpand(bundle.eventId)}
                              className="relative z-0 isolate flex cursor-pointer items-center py-4"
                              style={{ gridColumn: `2 / span ${dayCount}` }}
                            >
                              {/* Background Day Grid Lines & Weekend Shade */}
                              <div
                                className="pointer-events-none absolute inset-0 grid"
                                style={{
                                  gridTemplateColumns: `repeat(${dayCount}, minmax(38px, 1fr))`,
                                }}
                              >
                                {dayKeys.map((dk) => (
                                  <span
                                    key={dk}
                                    className={cx(
                                      "border-r border-line/35",
                                      isManilaWeekend(dk) && "bg-fg/[0.02]",
                                    )}
                                  />
                                ))}
                              </div>

                              {/* Markers */}
                              {todayIdx >= 0 && todayIdx < dayCount && (
                                <span
                                  title={`Today, ${formatManilaMonthDay(todayKey)}`}
                                  className="pointer-events-none absolute inset-y-0 z-20 w-px bg-foreground/75"
                                  style={{
                                    left: `${((todayIdx + 0.5) / dayCount) * 100}%`,
                                  }}
                                />
                              )}
                              {deadlineIdx >= 0 && deadlineIdx < dayCount && (
                                <span
                                  title={`Production deadline, ${formatManilaMonthDay(bundle.bounds.deadlineDate)}.`}
                                  className="pointer-events-none absolute inset-y-0 z-20 flex flex-col items-center"
                                  style={{
                                    left: `${((deadlineIdx + 0.5) / dayCount) * 100}%`,
                                  }}
                                >
                                  <Flag
                                    size={11}
                                    className="-translate-x-1/2 text-amber-300"
                                  />
                                  <span className="mt-0.5 h-full -translate-x-1/2 border-l border-dashed border-amber-300/65" />
                                </span>
                              )}
                              {eventIdx >= 0 && eventIdx < dayCount && (
                                <span
                                  title={`Event day, ${formatManilaMonthDay(bundle.bounds.eventDate)}.`}
                                  className="pointer-events-none absolute inset-y-0 z-20 flex flex-col items-center"
                                  style={{
                                    left: `${((eventIdx + 0.5) / dayCount) * 100}%`,
                                  }}
                                >
                                  <Star
                                    size={11}
                                    className="-translate-x-1/2 text-emerald-400"
                                  />
                                  <span className="mt-0.5 h-full -translate-x-1/2 border-l border-emerald-400/65" />
                                </span>
                              )}

                              {/* Event Gantt Bar */}
                              {bar.isVisible && (
                                <>
                                  <div
                                    style={{
                                      left: bar.leftPct,
                                      width: bar.widthPct,
                                    }}
                                    className="absolute z-10 h-8"
                                  >
                                    {isScheduled ? (
                                      <div
                                        className={cx(
                                          "relative h-full w-full overflow-hidden rounded-md border border-line bg-elev/80",
                                          bar.clippedLeft && "rounded-l-none",
                                          bar.clippedRight && "rounded-r-none",
                                        )}
                                      >
                                        <span
                                          className="absolute inset-y-0 left-0 bg-emerald-400/80"
                                          style={{
                                            width: `${bundle.weightedProgress.verified}%`,
                                          }}
                                        />
                                        <span
                                          className="absolute inset-y-0 bg-amber-300/80"
                                          style={{
                                            left: `${bundle.weightedProgress.verified}%`,
                                            width: `${Math.max(
                                              0,
                                              bundle.weightedProgress
                                                .submitted -
                                              bundle.weightedProgress
                                                .verified,
                                            )}%`,
                                          }}
                                        />
                                        {labelInside && (
                                          <span
                                            className="absolute right-2 top-1/2 z-10 -translate-y-1/2 truncate text-xs font-medium text-foreground"
                                            title="Event progress is the hours-weighted average of asset progress."
                                          >
                                            {eventBarLabel}
                                          </span>
                                        )}
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          onNavigate?.("module-crew-scheduling", {
                                            eventId: bundle.eventId,
                                          })
                                        }}
                                        className={cx(
                                          "flex h-full w-full items-center gap-1.5 overflow-hidden rounded-md border border-dashed border-line bg-card/40 px-3 text-left text-[11px] text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground",
                                          bar.clippedLeft && "rounded-l-none",
                                          bar.clippedRight && "rounded-r-none",
                                        )}
                                      >
                                        <span className="truncate">
                                          Not scheduled yet. Set the start date
                                          and work hours in Crew and Scheduling
                                        </span>
                                        <ExternalLink
                                          size={11}
                                          className="shrink-0"
                                        />
                                      </button>
                                    )}
                                  </div>
                                  {isScheduled &&
                                    (labelOutsideRight || labelOutsideLeft) && (
                                      <span
                                        style={
                                          labelOutsideRight
                                            ? {
                                              left: `calc(${bar.rightNum}% + 10px)`,
                                            }
                                            : {
                                              right: `calc(${100 - bar.leftNum}% + 10px)`,
                                            }
                                        }
                                        className="pointer-events-none absolute top-1/2 z-10 -translate-y-1/2 whitespace-nowrap text-xs font-medium text-foreground"
                                        title="Event progress is the hours-weighted average of asset progress."
                                      >
                                        {eventBarLabel}
                                      </span>
                                    )}
                                </>
                              )}
                            </div>
                          </div>

                          {isOpen &&
                            bundle.jobs.map((job) => (
                              <AssetGanttRow
                                key={job.id}
                                bundle={bundle}
                                job={job}
                                dayKeys={dayKeys}
                                dayCount={dayCount}
                                todayKey={todayKey}
                                bar={bar}
                                afterShiftPhotos={state.afterShiftPhotos}
                                onClick={() => setDetailJobId(job.id)}
                              />
                            ))}
                        </div>
                      )
                    })
                    : sortedFlatJobs.map(({ bundle, job }) => {
                      const bar = getBarBounds(
                        bundle.bounds.startDate,
                        bundle.bounds.receivedDate,
                        bundle.bounds.deadlineDate,
                      )
                      return (
                        <AssetGanttRow
                          key={job.id}
                          bundle={bundle}
                          job={job}
                          dayKeys={dayKeys}
                          dayCount={dayCount}
                          todayKey={todayKey}
                          bar={bar}
                          flat
                          afterShiftPhotos={state.afterShiftPhotos}
                          onClick={() => setDetailJobId(job.id)}
                        />
                      )
                    })}
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Crew Capacity Drawer (Image 4) */}
      <Drawer
        open={capacityOpen}
        collapseSidebar={false}
        onClose={() => setCapacityOpen(false)}
        title="Crew capacity"
        subtitle="Work needed compared with what the crew can do each day"
        eyebrow="DAILY CREW PLAN"
        footer={
          <div className="flex items-start gap-2 text-xs text-muted-foreground">
            <Info size={14} className="mt-0.5 shrink-0" />
            <span>
              Crew can do equals assigned people × 8 hours each day. Includes
              events that have a crew plan but are not confirmed yet.
            </span>
          </div>
        }
      >
        <div className="space-y-5">
          <div className="flex items-center justify-between rounded-xl border border-line bg-elev/40 px-4 py-3.5">
            <span className="text-xs text-muted-foreground">
              Total event labor hours
            </span>
            <strong className="text-2xl font-semibold tabular-nums text-foreground">
              {totalNeedHours.toLocaleString()}
              <span className="ml-0.5 text-sm font-normal text-muted-foreground">
                h
              </span>
            </strong>
          </div>

          <div className="space-y-3">
            {dailyCapacity.map((day) => {
              const pct = day.capacity
                ? Math.max(
                  4,
                  Math.min(100, Math.round((day.needed / day.capacity) * 100)),
                )
                : day.needed > 0
                  ? 100
                  : 0
              return (
                <div
                  key={day.dateKey}
                  className="rounded-xl border border-line bg-elev/30 p-3.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold text-foreground">
                      {formatManilaMonthDay(day.dateKey)}
                    </p>
                    <span className="text-[11px] text-muted-foreground">
                      {day.peopleAssigned === 1
                        ? "1 person assigned"
                        : `${day.peopleAssigned} people assigned`}
                    </span>
                  </div>

                  <div className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full border border-line bg-elev/50">
                    {pct > 0 && (
                      <div
                        className={cx(
                          "h-full rounded-full transition-all",
                          day.overloaded ? "bg-rose-500" : "bg-amber-300/85",
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    )}
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-3 border-t border-line/60 pt-2.5 text-[11px]">
                    <div>
                      <span className="block text-muted-foreground">
                        Work needed
                      </span>
                      <strong className="tabular-nums text-foreground">
                        {day.needed.toFixed(1)}h
                      </strong>
                    </div>
                    <div>
                      <span className="block text-muted-foreground">
                        Crew can do
                      </span>
                      <strong className="tabular-nums text-foreground">
                        {day.capacity.toFixed(1)}h
                      </strong>
                    </div>
                    <div>
                      <span className="block text-muted-foreground">
                        Over by
                      </span>
                      <strong
                        className={cx(
                          "tabular-nums",
                          day.overBy > 0
                            ? "text-rose-400"
                            : "text-muted-foreground",
                        )}
                      >
                        {day.overBy.toFixed(1)}h
                      </strong>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-amber-300/85" />
              Work needed
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm border border-line bg-elev/50" />
              Crew can do
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-rose-500" />
              Over by
            </span>
          </div>
        </div>
      </Drawer>

      {/* Asset Detail Drawer (Image 3) */}
      <Drawer
        open={Boolean(detailJob && detailBundle)}
        onClose={() => setDetailJobId(null)}
        collapseSidebar={false}
        title={detailJob?.spec.name ?? ""}
        subtitle={
          detailJob && detailBundle
            ? (() => {
              const labor = getJobLaborMetrics(
                detailJob,
                detailBundle.bounds.days,
              )
              return `${detailJob.spec.requestedQty} ${detailJob.spec.requestedQty === 1 ? "item" : "items"
                } · ${labor.perItemDisplayHours !== null
                  ? `${labor.perItemDisplayHours}h`
                  : "—h"
                } estimated labor per item`
            })()
            : undefined
        }
        eyebrow={
          detailBundle
            ? `ASSET PROGRESS · ${detailBundle.eventName.toUpperCase()}`
            : undefined
        }
        titleClassName="mt-1"
        bodyClassName="pt-2 pb-5"
        footer={
          detailJob && detailBundle ? (
            <div className="flex w-full items-center justify-start border-t border-line pt-4">
              <Button
                onClick={() => {
                  const eid = detailBundle.eventId
                  const jid = detailJob.id
                  setDetailJobId(null)
                  onNavigate?.("module-verification", {
                    eventId: eid,
                    jobId: jid,
                  })
                }}
              >
                <ExternalLink size={14} />
                Open in Verification
              </Button>
            </div>
          ) : undefined
        }
      >
        {detailJob && detailBundle && (
          <AssetDetailBody
            job={detailJob}
            bundle={detailBundle}
            state={state}
            todayKey={todayKey}
          />
        )}
      </Drawer>
    </div>
  )
}

function AssetGanttRow({
  bundle,
  job,
  dayKeys,
  dayCount,
  todayKey,
  bar,
  flat = false,
  afterShiftPhotos,
  onClick,
}: {
  bundle: EventBundle
  job: FabricationJob
  dayKeys: string[]
  dayCount: number
  todayKey: string
  bar: {
    isVisible: boolean
    clippedLeft: boolean
    clippedRight: boolean
    leftNum: number
    widthNum: number
    rightNum: number
    leftPct: string
    widthPct: string
  }
  flat?: boolean
  afterShiftPhotos: ReturnType<typeof useOperationsStore>["afterShiftPhotos"]
  onClick: () => void
}) {
  const status = getV0AssetStatus(job)
  const prog = getJobProgressMetrics(job)
  const labor = getJobLaborMetrics(job, bundle.bounds.days)
  const expected = getExpectedProgress(
    bundle.bounds.startDate,
    bundle.bounds.days,
    todayKey,
  )
  const behind = isJobBehindSchedule(
    job,
    bundle.bounds.startDate,
    bundle.bounds.days,
    todayKey,
  )
  const updateInfo = doesJobNeedUpdate(
    job,
    bundle.bounds.startDate,
    bundle.bounds.days,
    todayKey,
    afterShiftPhotos,
  )
  const crewEmails =
    job.participantEmails && job.participantEmails.length > 0
      ? job.participantEmails
      : job.assignedCrewEmails
  const leadName =
    job.productionLeadName ||
    bundle.order?.eventRoster?.find(
      (r) =>
        r.crewEmail.toLowerCase() ===
        (job.productionLeadEmail || crewEmails[0] || "").toLowerCase(),
    )?.crewName ||
    crewEmails[0] ||
    "Crew not generated"

  const latestDate = getLatestDateLabel(job, afterShiftPhotos, todayKey)
  const isScheduled =
    bundle.bounds.hasConfirmedPlan || crewEmails.length > 0
  const barLabel =
    status === "Unscheduled"
      ? "Not scheduled yet"
      : `${prog.submittedPct}% finished · ${prog.verifiedPct}% approved`
  const labelOutsideRight = isScheduled && bar.isVisible && bar.rightNum <= 76
  const labelOutsideLeft =
    isScheduled && bar.isVisible && !labelOutsideRight && bar.widthNum < 28
  const labelInside = !isScheduled || (!labelOutsideRight && !labelOutsideLeft)

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${job.spec.name}, ${ASSET_STATUS_LABELS[status]}, ${prog.submittedPct}% finished, ${prog.verifiedPct}% approved`}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onClick()
        }
      }}
      className="grid cursor-pointer touch-pan-x items-stretch transition-colors hover:bg-elev/20 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      style={{
        gridTemplateColumns: `300px repeat(${dayCount}, minmax(38px, 1fr))`,
      }}
    >
      <div
        className={cx(
          "sticky left-0 z-30 border-r border-line bg-card py-3 pr-3 dark:bg-[#0e0e0e]",
          flat ? "pl-4" : "pl-5",
        )}
      >
        {!flat && (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-5 border-l border-line"
          />
        )}
        <div
          className={cx(
            "w-full space-y-1 text-left",
            !flat && "pl-3.5",
          )}
        >
          <p className="text-xs font-semibold text-foreground">
            {job.spec.name}
          </p>
          {flat && (
            <span
              className={cx(
                "inline-block max-w-full truncate rounded-full border px-2 py-0.5 text-[10px]",
                bundle.accentClass,
              )}
            >
              {bundle.eventName}
            </span>
          )}
          <p className="text-[11px] text-muted-foreground">
            {job.spec.requestedQty}{" "}
            {job.spec.requestedQty === 1 ? "item" : "items"} -{" "}
            {labor.perItemDisplayHours ?? "—"} hours each
          </p>
          <p className="text-[11px] text-muted-foreground">
            {crewEmails.length > 1
              ? `Team of ${crewEmails.length} - ${leadName} sends updates`
              : `Works alone - ${leadName} sends updates`}
          </p>
          <p className="text-[11px] text-muted-foreground/80">{latestDate}</p>
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            <Badge tone={getAssetStatusTone(status)}>
              {ASSET_STATUS_LABELS[status]}
            </Badge>
            {behind && <Badge tone="danger">Behind schedule</Badge>}
            {updateInfo.needsUpdate && (
              <Badge tone="warning">Needs update</Badge>
            )}
          </div>
        </div>
      </div>

      <div
        className="relative z-0 isolate flex items-center py-4"
        style={{ gridColumn: `2 / span ${dayCount}` }}
      >
        {/* Background Day Grid Lines */}
        <div
          className="pointer-events-none absolute inset-0 grid"
          style={{
            gridTemplateColumns: `repeat(${dayCount}, minmax(38px, 1fr))`,
          }}
        >
          {dayKeys.map((dk) => (
            <span
              key={dk}
              className={cx(
                "border-r border-line/35",
                isManilaWeekend(dk) && "bg-fg/[0.015]",
              )}
            />
          ))}
        </div>

        {bar.isVisible && (
          <>
            <div
              style={{ left: bar.leftPct, width: bar.widthPct }}
              className="absolute z-10 h-7"
            >
              <div
                className={cx(
                  "relative flex h-full w-full items-center overflow-hidden rounded-md border transition-opacity hover:opacity-90",
                  bar.clippedLeft && "rounded-l-none",
                  bar.clippedRight && "rounded-r-none",
                  isScheduled
                    ? "border-line bg-elev/75"
                    : "border-dashed border-line bg-card/40",
                )}
              >
                {isScheduled && (
                  <>
                    <span
                      className="absolute inset-y-0 left-0 bg-emerald-400/80"
                      style={{ width: `${prog.verifiedPct}%` }}
                    />
                    <span
                      className="absolute inset-y-0 bg-amber-300/80"
                      style={{
                        left: `${prog.verifiedPct}%`,
                        width: `${Math.max(0, prog.submittedPct - prog.verifiedPct)}%`,
                      }}
                    />
                    {expected > 0 && (
                      <span
                        title="Where this item should be by today."
                        className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-foreground/85"
                        style={{ left: `${expected}%` }}
                      />
                    )}
                  </>
                )}
                {labelInside && (
                  <span
                    className={cx(
                      "relative z-10 truncate px-2.5 text-[11px]",
                      isScheduled
                        ? "ml-auto font-medium text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {barLabel}
                  </span>
                )}
              </div>
            </div>
            {isScheduled && (labelOutsideRight || labelOutsideLeft) && (
              <span
                style={
                  labelOutsideRight
                    ? { left: `calc(${bar.rightNum}% + 10px)` }
                    : { right: `calc(${100 - bar.leftNum}% + 10px)` }
                }
                className="pointer-events-none absolute top-1/2 z-10 -translate-y-1/2 whitespace-nowrap text-xs font-medium text-foreground"
              >
                {barLabel}
              </span>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function getLatestDateLabel(
  job: FabricationJob,
  afterShiftPhotos: ReturnType<typeof useOperationsStore>["afterShiftPhotos"],
  todayKey: string,
): string {
  const dates: string[] = [
    ...(job.submissions ?? []).map((s) => s.submittedAt.slice(0, 10)),
    ...(job.groupProgressReports ?? []).map((g) => g.manilaDate),
    ...(job.contributions ?? []).map((c) => c.manilaDate),
    ...afterShiftPhotos
      .filter(
        (p) =>
          p.fabricationJobId === job.id ||
          job.linkedShiftPhotoIds.includes(p.id),
      )
      .map((p) => p.submittedAt.slice(0, 10)),
  ]
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()
  const latest = dates[dates.length - 1]
  if (!latest) return "No update yet"
  const diff = manilaDaysBetween(latest, todayKey)
  if (diff <= 0) return "Last update: today"
  if (diff === 1) return "Last update: yesterday"
  return `Last update: ${diff} days ago`
}

function AssetDetailBody({
  job,
  bundle,
  state,
  todayKey,
}: {
  job: FabricationJob
  bundle: EventBundle
  state: ReturnType<typeof useOperationsStore>
  todayKey: string
}) {
  const status = getV0AssetStatus(job)
  const prog = getJobProgressMetrics(job)
  const expected = getExpectedProgress(
    bundle.bounds.startDate,
    bundle.bounds.days,
    todayKey,
  )
  const behind = isJobBehindSchedule(
    job,
    bundle.bounds.startDate,
    bundle.bounds.days,
    todayKey,
  )
  const updateInfo = doesJobNeedUpdate(
    job,
    bundle.bounds.startDate,
    bundle.bounds.days,
    todayKey,
    state.afterShiftPhotos,
  )
  const crewEmails =
    job.participantEmails && job.participantEmails.length > 0
      ? job.participantEmails
      : job.assignedCrewEmails
  const reporterEmail = (
    job.productionLeadEmail ||
    crewEmails[0] ||
    ""
  ).toLowerCase()
  const rosterNameMap = new Map(
    (bundle.order?.eventRoster ?? []).map((r) => [
      r.crewEmail.toLowerCase(),
      r.crewName,
    ]),
  )
  const updates = getJobSubmissionHistory(job)
  const deadlinePassed = todayKey > bundle.bounds.deadlineDate

  const ringRadius = 38
  const ringCircumference = 2 * Math.PI * ringRadius
  const clampedVerifiedPct = Math.min(100, Math.max(0, prog.verifiedPct))
  const ringOffset = ringCircumference * (1 - clampedVerifiedPct / 100)

  return (
    <div className="space-y-5">
      <div className="border-b border-line" />
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={getAssetStatusTone(status)}>
          {ASSET_STATUS_LABELS[status]}
        </Badge>
        {behind && <Badge tone="danger">Behind schedule</Badge>}
        {updateInfo.needsUpdate && (
          <Badge tone="warning">Needs update</Badge>
        )}
      </div>

      {/* Progress Ring & Metrics (Image 3) */}
      <div className="rounded-xl border border-line bg-elev/40 p-4">
        <div className="flex flex-wrap items-center gap-5">
          <div className="relative grid size-22 shrink-0 place-items-center">
            <svg className="size-22 -rotate-90" viewBox="0 0 88 88" aria-hidden>
              <circle
                cx="44"
                cy="44"
                r={ringRadius}
                fill="none"
                stroke="currentColor"
                strokeWidth="6"
                className="text-elev"
              />
              {clampedVerifiedPct > 0 && (
                <circle
                  cx="44"
                  cy="44"
                  r={ringRadius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="6"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  strokeLinecap="round"
                  className="text-emerald-500 transition-all dark:text-emerald-400"
                />
              )}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-2 text-center leading-tight">
              <strong className="text-sm font-semibold tabular-nums text-foreground">
                {prog.verifiedPct}%
              </strong>
              <span className="mt-0.5 text-[10px] font-medium text-foreground/80">
                Approved
              </span>
            </div>
          </div>

          <div className="grid flex-1 grid-cols-2 gap-x-6 gap-y-3">
            <div>
              <span className="text-[11px] text-muted-foreground">
                Finished
              </span>
              <p className="text-sm font-semibold tabular-nums text-foreground">
                {prog.submittedPct}%
              </p>
            </div>
            <div>
              <span className="text-[11px] text-muted-foreground">
                Approved
              </span>
              <p className="text-sm font-semibold tabular-nums text-foreground">
                {prog.verifiedPct}%
              </p>
            </div>
            <div>
              <span className="text-[11px] text-muted-foreground">
                Expected
              </span>
              <p className="text-sm font-semibold tabular-nums text-foreground">
                {expected}%
              </p>
            </div>
            <div>
              <span className="text-[11px] text-muted-foreground">
                Required
              </span>
              <p className="text-sm font-semibold tabular-nums text-foreground">
                {prog.requestedQty} {prog.requestedQty === 1 ? "item" : "items"}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Assigned Crew */}
      <div className="flex flex-wrap items-center gap-3 border-b border-line pb-4">
        <span className="text-xs text-muted-foreground">Crew</span>
        {crewEmails.length === 0 ? (
          <span className="text-xs text-muted-foreground">—</span>
        ) : (
          <div className="flex flex-wrap gap-2">
            {crewEmails.map((email) => {
              const name = rosterNameMap.get(email.toLowerCase()) ?? email
              const isReporter = email.toLowerCase() === reporterEmail
              return (
                <span
                  key={email}
                  className="inline-flex items-center gap-1.5 text-xs"
                >
                  <span className="grid size-6 place-items-center rounded-full bg-elev text-[10px] font-semibold text-foreground">
                    {getInitials(name)}
                  </span>
                  <span className="font-medium text-foreground">{name}</span>
                  {isReporter && (
                    <Tooltip content="Sends updates for this item">
                      <span className="inline-flex items-center text-amber-300">
                        <Star
                          size={12}
                          fill="currentColor"
                          aria-label="Sends updates"
                        />
                      </span>
                    </Tooltip>
                  )}
                </span>
              )
            })}
          </div>
        )}
      </div>

      {/* Expected Progress Bar */}
      <div className="space-y-1.5 border-b border-line pb-4">
        <p className="text-xs font-medium text-foreground">Expected progress</p>
        <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-elev">
          <div
            className="h-full bg-emerald-400/80"
            style={{ width: `${expected}%` }}
          />
        </div>
        <p className="text-[11px] text-muted-foreground">
          {expected}% expected by {formatManilaMonthDay(todayKey)}
        </p>
      </div>

      {/* Update History */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-foreground">
            Update history
          </h3>
          <span className="text-[11px] text-muted-foreground">
            {updates.length} {updates.length === 1 ? "update" : "updates"}
          </span>
        </div>

        {updates.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground">
            <Clock3 size={20} className="mx-auto mb-2 opacity-60" />
            <p className="font-semibold text-foreground">No update yet</p>
            <p className="mt-0.5">
              No crew update has been received for this asset.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {updates.map((u) => (
              <article
                key={u.id}
                className="rounded-xl border border-line bg-elev/30 p-3.5 text-xs space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    {u.source}
                  </span>
                  <time className="text-muted-foreground">
                    {fmtStamp(u.submittedAt)}
                  </time>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={u.statusTone}>{u.statusLabel}</Badge>
                  <span className="text-muted-foreground">{u.summary}</span>
                </div>
                {u.photos.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {u.photos.map((src, i) => (
                      <Visual
                        key={`${u.id}-${i}`}
                        src={src}
                        label={`${job.spec.name} evidence ${i + 1}`}
                        className="size-16 rounded-lg object-cover"
                      />
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>

      {/* Next Update Notice */}
      <div className="rounded-xl border border-line bg-elev/30 p-3.5 text-xs space-y-1">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <Clock3 size={13} />
            Next update notice
          </span>
          <strong className="text-foreground">
            {formatManilaMonthDay(updateInfo.nextNoticeDate)}
          </strong>
        </div>
        <p className="text-muted-foreground">
          Needs update if there is no progress by{" "}
          {formatManilaMonthDay(updateInfo.nextNoticeDate)}.
        </p>
        {deadlinePassed && job.status !== "Ready to Load" && (
          <p className="pt-1 text-amber-300">
            Production deadline has passed. Post-deadline update reopening is not
            supported by the operations store.
          </p>
        )}
      </div>
    </div>
  )
}
