import { useEffect, useMemo, useState } from "react"
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Box,
  Calendar,
  CalendarDays,
  FileText,
  Hammer,
  Layers,
  MapPin,
  Palette,
  Search,
  ShieldCheck,
  Truck,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react"
import { Badge, Button, Card, Input, PageHeader, cx } from "../../../components/ui/ui"
import { MANILA_TIME_ZONE } from "../../../auth/manilaTime"
import {
  FALLBACK_COVER,
  Visual,
  fmtStamp,
  pitchCover,
  registeredPitchTheme,
  themeByName,
} from "../../event-manager/shared"
import { resolveApprovedOrderMoodBoardBrief } from "./order-mood-board"
import { type Brief } from "../../event-manager/model"
import MoodBoardCanvas from "../../event-manager/mood-board/MoodBoardCanvas"
import { resolveOrderMoodBoardId } from "../../event-manager/mood-board/board-comments"
import {
  calculateGuestBasedEventStaffing,
  computeEventStaffingAndReadinessSummary,
  computeWarehouseOverviewData,
  getAvailableGroundCrewAccounts,
  getEventManifestLines,
  getEventOutboundDepartureState,
  setOperationsNavigationContext,
  useOperationsStore,
  setWarehouseSelectedEventId,
  type EventStaffingAndReadinessSummary,
  type OperationsNavigationContext,
  type OpsActor,
} from "../../../operations/store"
import { getConfirmedOnsiteLeaveOverlaps } from "./crewSchedulingUtils"
import OnsiteLeaveOverlapAlert from "./OnsiteLeaveOverlapAlert"
import type {
  WarehouseOrderRequest,
} from "../../../operations/types"
import CustomFabricationModule from "./CustomFabricationModule"
import DamageMissingReportsModule from "./DamageMissingReportsModule"
import DispatchReturnsModule from "./DispatchReturnsModule"
import PersonnelDeploymentModule from "./PersonnelDeploymentModule"

function parseManilaDateTime(value?: string): Date | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  const normalized = /(?:Z|[+-]\d{2}:\d{2})$/i.test(trimmed)
    ? trimmed
    : /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
      ? `${trimmed}T00:00:00+08:00`
      : `${trimmed}+08:00`
  const parsed = new Date(normalized)
  const target = Number.isNaN(parsed.getTime()) ? new Date(trimmed) : parsed
  return Number.isNaN(target.getTime()) ? null : target
}

function formatEventCardDateTimeRange(start?: string, end?: string): string {
  const startDate = parseManilaDateTime(start)
  if (!startDate) return start?.trim() || "Not scheduled"

  const fmtDate = (date: Date) =>
    date.toLocaleDateString("en-US", {
      timeZone: MANILA_TIME_ZONE,
      month: "short",
      day: "numeric",
      year: "numeric",
    })
  const fmtTime = (date: Date) =>
    date.toLocaleTimeString("en-US", {
      timeZone: MANILA_TIME_ZONE,
      hour: "numeric",
      minute: "2-digit",
    })
  const dateKey = (date: Date) =>
    date.toLocaleDateString("en-CA", {
      timeZone: MANILA_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })

  const startLabel = `${fmtDate(startDate)}, ${fmtTime(startDate)}`
  const endDate = parseManilaDateTime(end)
  if (!endDate) return startLabel

  if (dateKey(startDate) === dateKey(endDate)) {
    return `${startLabel} – ${fmtTime(endDate)}`
  }
  return `${startLabel} – ${fmtDate(endDate)}, ${fmtTime(endDate)}`
}

type EventWorkspaceTab =
  | "overview"
  | "mood-board"
  | "assets"
  | "crew"
  | "production"
  | "verification"
  | "dispatch"
  | "damage"

function resolveEventCover(order: WarehouseOrderRequest): {
  src: string
  alt: string
} {
  const brief = resolveApprovedOrderMoodBoardBrief(order)
  if (brief) {
    return {
      src: pitchCover(brief),
      alt: `${order.eventTitle || "Event"} cover image`,
    }
  }
  const themeCover = themeByName(order.theme)?.image
  const pinImage = order.moodBoardPins?.find((p) => p.image)?.image
  return {
    src: themeCover ?? pinImage ?? FALLBACK_COVER,
    alt: `${order.eventTitle || "Event"} cover image`,
  }
}

export default function OrderRequestsModule({
  actor,
  onNavigate,
  initialEventId,
}: {
  actor: OpsActor
  onNavigate: (
    route: string,
    ctx?: string | Partial<OperationsNavigationContext>,
  ) => void
  initialEventId?: string
}) {
  const state = useOperationsStore()
  const [selectedEventId, setSelectedEventId] = useState<string>(() => {
    if (initialEventId && state.orderRequests.some((o) => o.eventId === initialEventId)) {
      return initialEventId
    }
    return ""
  })
  const [workspaceTab, setWorkspaceTab] = useState<EventWorkspaceTab>("overview")
  const [embeddedJobId, setEmbeddedJobId] = useState<string | undefined>(undefined)
  const [embeddedReportId, setEmbeddedReportId] = useState<string | undefined>(undefined)
  const [embeddedDispatchSubView, setEmbeddedDispatchSubView] = useState<
    "dispatch" | "transport" | "returns" | undefined
  >(undefined)
  const [listQuery, setListQuery] = useState("")
  const [listStatusFilter, setListStatusFilter] = useState<string>("All")
  useEffect(() => {
    if (initialEventId && state.orderRequests.some((o) => o.eventId === initialEventId)) {
      setSelectedEventId(initialEventId)
    } else if (initialEventId === undefined) {
      setSelectedEventId("")
    }
  }, [initialEventId, state.orderRequests])

  const overviewData = useMemo(() => computeWarehouseOverviewData(state), [state])
  const summaryByEventId = useMemo(() => {
    const map = new Map<string, EventStaffingAndReadinessSummary>()
    for (const summary of overviewData.eventSummaries) {
      map.set(summary.eventId, summary)
    }
    for (const item of state.orderRequests) {
      if (!map.has(item.eventId)) {
        map.set(
          item.eventId,
          computeEventStaffingAndReadinessSummary(state, item),
        )
      }
    }
    return map
  }, [overviewData.eventSummaries, state])

  const getOrderDisplayStatus = (
    item: WarehouseOrderRequest,
    summary?: EventStaffingAndReadinessSummary,
  ): {
    label: string
    tone: EventStaffingAndReadinessSummary["readiness"]["tone"]
  } => {
    if (item.warehouseClosed) {
      return { label: "Completed", tone: "success" }
    }
    return {
      label: summary?.readiness.statusLabel ?? "Configuration pending",
      tone: summary?.readiness.tone ?? "warning",
    }
  }

  const getOrderProgressDisplay = (
    item: WarehouseOrderRequest,
    summary?: EventStaffingAndReadinessSummary,
  ): {
    label: string
    value: string
    pct: number
    isComplete: boolean
    isNumeric: boolean
  } => {
    if (item.warehouseClosed) {
      return {
        label: "Event progress",
        value: "Completed",
        pct: 100,
        isComplete: true,
        isNumeric: false,
      }
    }

    const readyJobs = summary?.readiness.readyToLoadJobs ?? 0
    const totalJobs = summary?.readiness.totalJobs ?? 0
    if (totalJobs > 0 && readyJobs < totalJobs) {
      return {
        label: "Custom builds ready",
        value: `${readyJobs}/${totalJobs}`,
        pct: Math.min(100, Math.round((readyJobs / totalJobs) * 100)),
        isComplete: false,
        isNumeric: true,
      }
    }

    if (item.warehouseArrival || item.returnChecklist) {
      return {
        label: "Event progress",
        value: "Warehouse return",
        pct: 80,
        isComplete: false,
        isNumeric: false,
      }
    }
    if (item.venueArrival) {
      return {
        label: "Event progress",
        value: "Venue arrival",
        pct: 60,
        isComplete: false,
        isNumeric: false,
      }
    }
    const departureState = getEventOutboundDepartureState(item)
    if (departureState.allDeparted) {
      return {
        label: "Event progress",
        value: "Dispatched",
        pct: 40,
        isComplete: false,
        isNumeric: false,
      }
    }
    if (departureState.partiallyDeparted) {
      const basePct = item.loadingChecklist ? 20 : 0
      const partialPct = Math.min(
        39,
        basePct +
          Math.round(
            ((40 - basePct) * departureState.departedCount) /
              departureState.totalOutbound,
          ),
      )
      return {
        label: "Event progress",
        value:
          departureState.progressLabel ??
          `${departureState.departedCount} of ${departureState.totalOutbound} ${
            departureState.totalOutbound === 1 ? "truck" : "trucks"
          } dispatched`,
        pct: partialPct,
        isComplete: false,
        isNumeric: false,
      }
    }
    if (item.loadingChecklist) {
      return {
        label: "Event progress",
        value: "Loaded",
        pct: 20,
        isComplete: false,
        isNumeric: false,
      }
    }
    return {
      label: "Event progress",
      value: "Preparing",
      pct: 0,
      isComplete: false,
      isNumeric: false,
    }
  }
  const order = selectedEventId
    ? state.orderRequests.find((o) => o.eventId === selectedEventId)
    : undefined
  const [boardSelectedPinId, setBoardSelectedPinId] = useState<string | null>(null)
  const [boardFullScreen, setBoardFullScreen] = useState(false)
  const approvedBoardBrief = useMemo(
    () => resolveApprovedOrderMoodBoardBrief(order),
    [order],
  )
  const resolvedBoardId = resolveOrderMoodBoardId(order)

  useEffect(() => {
    setBoardSelectedPinId(null)
    setBoardFullScreen(false)
    setEmbeddedJobId(undefined)
    setEmbeddedReportId(undefined)
    setEmbeddedDispatchSubView(undefined)
  }, [order?.eventId])

  if (state.orderRequests.length === 0) {
    return (
      <div>
        <PageHeader
          crumbs={["Dashboard", "Events"]}
          title="Events"
          subtitle="Approve an event in Event Manager to publish its Warehouse event workspace here."
        />
        <Card className="p-8 text-center text-muted-foreground">
          No approved event Order Requests have been published yet.
        </Card>
      </div>
    )
  }

  // ── VIEW A: EVENT LIST GRID (3 cols desktop, 2 tablet, 1 mobile) ──
  if (!order) {
    const statusOptions = [
      "All",
      ...Array.from(
        new Set(
          state.orderRequests.map((item) =>
            getOrderDisplayStatus(item, summaryByEventId.get(item.eventId))
              .label,
          ),
        ),
      ),
    ]
    const q = listQuery.trim().toLowerCase()
    const filteredEvents = state.orderRequests.filter((item) => {
      const summary = summaryByEventId.get(item.eventId)
      const statusLabel = getOrderDisplayStatus(item, summary).label
      if (listStatusFilter !== "All" && statusLabel !== listStatusFilter) {
        return false
      }
      if (!q) return true
      const leadLabel = summary?.teamLeadSummary.displayLabel ?? ""
      return `${item.id} ${item.eventTitle} ${item.clientName} ${item.venue} ${leadLabel}`
        .toLowerCase()
        .includes(q)
    })

    return (
      <div className="space-y-5">
        <PageHeader
          crumbs={["Dashboard", "Events"]}
          title="Events"
          subtitle="Browse approved events, monitor Warehouse readiness, and open an event workspace."
        />

        {/* Derived Status Filters & Search */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter events by status">
          {statusOptions.map((opt) => {
            const count =
              opt === "All"
                ? state.orderRequests.length
                : state.orderRequests.filter(
                    (o) =>
                      getOrderDisplayStatus(o, summaryByEventId.get(o.eventId))
                        .label === opt,
                  ).length
            const active = listStatusFilter === opt
            return (
              <button
                key={opt}
                type="button"
                onClick={() => setListStatusFilter(opt)}
                className={cx(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors",
                  active
                    ? "border-accent bg-accent text-accent-foreground"
                    : "border-line bg-card text-muted-foreground hover:bg-fg/[0.04] hover:text-foreground",
                )}
              >
                <span>{opt}</span>
                <span className="tabular-nums opacity-75">({count})</span>
              </button>
            )
          })}
          </div>

          <div className="relative w-full sm:ml-auto sm:w-72">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={listQuery}
              onChange={(e) => setListQuery(e.target.value)}
              placeholder="Search event, order ID, client, venue..."
              aria-label="Search events"
              className="pl-9"
            />
          </div>
        </div>

        {filteredEvents.length === 0 ? (
          <Card className="p-8 text-center space-y-3">
            <p className="text-sm font-semibold text-foreground">
              No matching events found
            </p>
            <p className="text-xs text-muted-foreground">
              Try adjusting your search or status filter.
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setListQuery("")
                  setListStatusFilter("All")
                }}
              >
                Clear filters
              </Button>
            </div>
          </Card>
        ) : (
          <div className="dashboard-surfaces grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            {filteredEvents.map((item) => {
              const summary = summaryByEventId.get(item.eventId)
              const { label: statusLabel, tone: statusTone } =
                getOrderDisplayStatus(item, summary)
              const progress = getOrderProgressDisplay(item, summary)
              const cover = resolveEventCover(item)

              return (
                <Card
                  key={item.id}
                  className="wh-workspace-card min-w-0 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedEventId(item.eventId)
                      setWorkspaceTab("overview")
                      setOperationsNavigationContext({ eventId: item.eventId }, { merge: true })
                    }}
                    className="group flex h-full w-full cursor-pointer flex-col justify-between gap-3.5 rounded-[inherit] p-2 pb-4 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    <div className="space-y-3">
                      <div className="relative aspect-[412/250] w-full overflow-hidden rounded-lg bg-fg/[0.04]">
                        <Visual
                          src={cover.src}
                          fallbackSrc={FALLBACK_COVER}
                          label={cover.alt}
                          className="size-full object-cover object-center"
                        />
                        <div className="absolute right-2.5 top-2.5">
                          {statusTone === "warning" ? (
                            <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-1 text-[12px] font-semibold leading-4 text-amber-900 shadow-sm ring-1 ring-inset ring-amber-300/80 dark:bg-amber-950/95 dark:text-amber-200 dark:ring-amber-400/35">
                              {statusLabel}
                            </span>
                          ) : (
                            <div className="rounded-full bg-card/95 shadow-sm backdrop-blur-sm">
                              <Badge tone={statusTone}>{statusLabel}</Badge>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="space-y-1.5 px-2">
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Calendar className="size-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">
                            {formatEventCardDateTimeRange(item.startDateTime, item.endDateTime)}
                          </span>
                        </div>
                        <h3 className="line-clamp-2 text-[15px] font-semibold leading-snug text-foreground">
                          {item.eventTitle}
                        </h3>
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">
                            {item.venue || "Not configured"}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3 border-t border-line px-2 pt-3 text-xs">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">
                            {progress.label}
                          </span>
                          <span
                            className={cx(
                              "font-semibold text-foreground",
                              progress.isNumeric && "font-mono tabular-nums",
                            )}
                          >
                            {progress.value}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-fg/10">
                          <div
                            className={cx(
                              "h-full rounded-full transition-[width] duration-300",
                              progress.isComplete
                                ? "bg-success"
                                : "bg-foreground/70",
                            )}
                            style={{ width: `${progress.pct}%` }}
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="truncate font-mono text-muted-foreground">
                          {item.id}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-foreground/85 transition-colors duration-150 group-hover:text-foreground group-focus-visible:text-foreground">
                          <span>Open workspace</span>
                          <ArrowRight
                            className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5 group-focus-visible:translate-x-0.5"
                            aria-hidden="true"
                          />
                        </span>
                      </div>
                    </div>
                  </button>
                </Card>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const manifestLines = getEventManifestLines(state, order.eventId)
  const eventIncidents = state.incidentReports.filter((r) => r.eventId === order.eventId)
  const eventFabJobs = state.fabricationJobs.filter((j) => j.eventId === order.eventId)
  const stockAssets = order.stockLines.filter((line) => line.category !== "Custom Fabrication")
  const eventDeficits = state.deficitQueue.filter((d) => d.eventId === order.eventId)
  const guestStaffing = calculateGuestBasedEventStaffing(order.pax)
  const activeRoster = (order.eventRoster ?? []).filter((r) => !r.removedAt)
  const availableCrew = getAvailableGroundCrewAccounts()
  const onsiteLeaveOverlaps = getConfirmedOnsiteLeaveOverlaps(
    state,
    order,
    availableCrew,
  )
  const explicitLeadLabel =
    order.teamLeadEmail && order.teamLeadExplicitlySelected !== false
      ? `${order.teamLeadName || order.teamLeadEmail} (${order.teamLeadEmail})`
      : order.teamLeadEmail
        ? `${order.teamLeadName || order.teamLeadEmail} (Needs confirmation)`
        : "Not selected"

  const eventSummary = summaryByEventId.get(order.eventId)
  const orderDisplayStatus = getOrderDisplayStatus(order, eventSummary)
  const totalRequestedUnits = order.stockLines.reduce(
    (s, l) => s + l.approvedRequestedQty,
    0,
  )
  const totalAllocatedUnits = order.stockLines.reduce(
    (s, l) => s + l.allocatedQty,
    0,
  )
  const totalPlannedManifest = manifestLines.reduce(
    (s, l) => s + l.plannedQty,
    0,
  )
  const totalLoadedManifest = manifestLines.reduce(
    (s, l) => s + l.loadedQty,
    0,
  )
  const openEventDeficits = eventDeficits.filter((d) => d.status !== "Fulfilled")
  const openEventIncidents = eventIncidents.filter(
    (i) => i.resolutionStatus !== "Resolved",
  )

  const workspaceTabs: {
    key: EventWorkspaceTab
    label: string
    icon: LucideIcon
    count?: number
  }[] = [
    { key: "overview", label: "Overview", icon: Layers },
    {
      key: "mood-board",
      label: "Mood Board",
      icon: Palette,
      count: order.moodBoardPins?.length ?? 0,
    },
    {
      key: "assets",
      label: "Assets",
      icon: Box,
      count: stockAssets.length + order.customSpecs.length + order.rentals.length,
    },
    { key: "crew", label: "Crew & Scheduling", icon: Users, count: activeRoster.length },
    { key: "production", label: "Production", icon: Hammer, count: eventFabJobs.length },
    {
      key: "verification",
      label: "Verification",
      icon: ShieldCheck,
      count: eventFabJobs.filter((j) => j.status === "Awaiting Verification").length,
    },
    {
      key: "dispatch",
      label: "Dispatch & Returns",
      icon: Truck,
      count: manifestLines.length,
    },
    {
      key: "damage",
      label: "Damage & Missing",
      icon: AlertTriangle,
      count: openEventIncidents.length,
    },
  ]

  const handleEmbeddedNavigate = (
    route: string,
    ctx?: string | Partial<OperationsNavigationContext>,
  ) => {
    const navCtx = typeof ctx === "string" ? { eventId: ctx } : ctx
    if (navCtx?.jobId !== undefined) {
      setEmbeddedJobId(navCtx.jobId)
    }
    if (navCtx?.reportId !== undefined) {
      setEmbeddedReportId(navCtx.reportId)
    }
    switch (route) {
      case "module-crew-scheduling":
        setWorkspaceTab("crew")
        return
      case "module-production":
        setWorkspaceTab("production")
        return
      case "module-verification":
        setWorkspaceTab("verification")
        return
      case "module-dispatch-returns":
        if (
          navCtx?.subView === "dispatch" ||
          navCtx?.subView === "transport" ||
          navCtx?.subView === "returns"
        ) {
          setEmbeddedDispatchSubView(navCtx.subView)
        }
        setWorkspaceTab("dispatch")
        return
      case "module-damage-missing-reports":
        setWorkspaceTab("damage")
        return
      case "module-events":
        setWorkspaceTab("assets")
        return
      default:
        onNavigate(route, ctx)
    }
  }

  return (
    <div className="min-w-0 space-y-6">
      {/* ── VIEW B: EVENT WORKSPACE HEADER ── */}
      <div className="dashboard-surfaces">
        <Card className="relative overflow-hidden p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setSelectedEventId("")
                  setWarehouseSelectedEventId("")
                  setEmbeddedJobId(undefined)
                  setEmbeddedReportId(undefined)
                  setEmbeddedDispatchSubView(undefined)
                  setOperationsNavigationContext({ eventId: undefined }, { merge: true })
                }}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground"
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
                <span>Back to Events</span>
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[13.2px] text-muted-foreground">{order.id}</span>
                <span className="inline-flex [&>span]:px-[11px]! [&>span]:py-[4.5px]! [&>span]:text-[13.2px]! [&>span]:leading-[17.6px]!">
                  <Badge tone="info">Theme: {order.theme}</Badge>
                </span>
                <span className="inline-flex [&>span]:px-[11px]! [&>span]:py-[4.5px]! [&>span]:text-[13.2px]! [&>span]:leading-[17.6px]!">
                  <Badge tone={orderDisplayStatus.tone}>
                    {orderDisplayStatus.label}
                  </Badge>
                </span>
                {openEventDeficits.length > 0 && (
                  <Badge tone="danger">
                    {openEventDeficits.length} shortage{openEventDeficits.length === 1 ? "" : "s"}
                  </Badge>
                )}
              </div>
            </div>

            <div className="min-w-0 space-y-2">
              <h2 className="break-words text-[26.4px] leading-tight font-semibold tracking-tight text-foreground">
                {order.eventTitle}
              </h2>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 break-words text-[13.2px] text-muted-foreground">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <MapPin className="size-[15.4px] shrink-0 text-[#c99e67]" aria-hidden="true" />
                  <span className="sr-only">Venue: </span>
                  <span className="font-normal text-muted-foreground">{order.venue || "Not configured"}</span>
                </span>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <CalendarDays className="size-[15.4px] shrink-0 text-[#c99e67]" aria-hidden="true" />
                  <span className="sr-only">Date: </span>
                  <span className="font-normal text-muted-foreground">{fmtStamp(order.startDateTime)} – {fmtStamp(order.endDateTime)}</span>
                </span>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <UserRound className="size-[15.4px] shrink-0 text-[#c99e67]" aria-hidden="true" />
                  <span className="sr-only">Team Lead: </span>
                  <span className="font-normal text-muted-foreground">{explicitLeadLabel}</span>
                </span>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <ShieldCheck className="size-[15.4px] shrink-0 text-[#c99e67]" aria-hidden="true" />
                  <span className="sr-only">Approved by </span>
                  <span className="font-normal text-muted-foreground">{order.approvedByName}</span>
                </span>
              </div>
            </div>

            {/* Event-Specific Tabs */}
            <div className="border-t border-line pt-3">
              <div
                className="flex w-fit max-w-full items-center gap-0.5 overflow-x-auto rounded-xl bg-transparent"
                role="tablist"
                aria-label="Event workspace sections"
              >
                {workspaceTabs.map((t) => {
                  const active = workspaceTab === t.key
                  const Icon = t.icon
                  return (
                    <button
                      key={t.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setWorkspaceTab(t.key)}
                      className={cx(
                        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-[7px] text-[13.2px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#737373]",
                        active
                          ? "bg-[#f5f5f5] font-semibold text-foreground dark:bg-[#292929] dark:text-[#fafafa] dark:shadow-[inset_0_0_0_1px_#363636]"
                          : "bg-transparent text-muted-foreground hover:bg-transparent hover:text-foreground dark:text-[#a3a3a3] dark:hover:bg-transparent dark:hover:text-[#fafafa]",
                      )}
                    >
                      <Icon className="size-[15.4px] shrink-0" aria-hidden="true" />
                      <span>{t.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
        </Card>
      </div>

      {/* TAB 1: EVENT OVERVIEW */}
      {workspaceTab === "overview" && (
        <div className="space-y-4">
          <OnsiteLeaveOverlapAlert
            overlaps={onsiteLeaveOverlaps}
            onReassign={() =>
              onNavigate("module-crew-scheduling", { eventId: order.eventId })
            }
          />
          <div className="dashboard-surfaces grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="relative overflow-hidden p-4 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Asset Fulfillment
              </div>
              <div className="text-xl font-bold tabular-nums text-foreground">
                {order.stockLines.length > 0
                  ? `${totalAllocatedUnits} / ${totalRequestedUnits} units`
                  : "Not configured"}
              </div>
              <p className="text-xs text-muted-foreground">
                {openEventDeficits.length > 0
                  ? `${openEventDeficits.length} open stock deficit(s)`
                  : "No open stock deficits"}
              </p>
              <button
                type="button"
                onClick={() => setWorkspaceTab("assets")}
                className="inline-flex items-center gap-1 text-xs font-semibold text-foreground hover:underline"
              >
                <span>View Assets</span>
                <ArrowRight className="size-3" aria-hidden="true" />
              </button>
            </Card>

            <Card className="relative overflow-hidden p-4 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Crew &amp; Schedule Readiness
              </div>
              <div className="text-xl font-bold text-foreground">
                {eventSummary?.crewPlanSummary.confirmed
                  ? eventSummary.crewPlanSummary.displayLabel
                  : activeRoster.length > 0
                    ? `${activeRoster.length} on roster`
                    : "Not configured"}
              </div>
              <p className="text-xs text-muted-foreground">
                {eventSummary?.crewPlanSummary.confirmed && activeRoster.length > 0
                  ? `${activeRoster.length} on roster · Scheduled capacity: ${eventSummary.scheduledCapacitySummary.displayLabel}`
                  : `Scheduled capacity: ${eventSummary?.scheduledCapacitySummary.displayLabel ?? "No timed shifts recorded"}`}
              </p>
              <button
                type="button"
                onClick={() => setWorkspaceTab("crew")}
                className="inline-flex items-center gap-1 text-xs font-semibold text-foreground hover:underline"
              >
                <span>Open Crew &amp; Scheduling</span>
                <ArrowRight className="size-3" aria-hidden="true" />
              </button>
            </Card>

            <Card className="relative overflow-hidden p-4 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Production Progress
              </div>
              <div className="text-xl font-bold tabular-nums text-foreground">
                {eventFabJobs.length > 0
                  ? `${eventSummary?.readiness.readyToLoadJobs ?? 0} / ${eventFabJobs.length} Ready`
                  : "No custom builds"}
              </div>
              <p className="text-xs text-muted-foreground">
                {eventSummary?.readiness.awaitingVerificationJobs
                  ? `${eventSummary.readiness.awaitingVerificationJobs} awaiting verification`
                  : `Estimated onsite crew: ${guestStaffing.rangeLabel}`}
              </p>
              <button
                type="button"
                onClick={() =>
                  setWorkspaceTab(
                    (eventSummary?.readiness.awaitingVerificationJobs ?? 0) > 0
                      ? "verification"
                      : "production",
                  )
                }
                className="inline-flex items-center gap-1 text-xs font-semibold text-foreground hover:underline"
              >
                <span>
                  {(eventSummary?.readiness.awaitingVerificationJobs ?? 0) > 0
                    ? "Open Verification"
                    : "Open Production"}
                </span>
                <ArrowRight className="size-3" aria-hidden="true" />
              </button>
            </Card>

            <Card className="relative overflow-hidden p-4 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Dispatch &amp; Deficits
              </div>
              <div className="text-xl font-bold tabular-nums text-foreground">
                {manifestLines.length > 0
                  ? `${totalLoadedManifest} / ${totalPlannedManifest} loaded`
                  : "Not configured"}
              </div>
              <p className="text-xs text-muted-foreground">
                {order.warehouseClosed
                  ? "Warehouse closed"
                  : order.outboundDeparture
                    ? "Dispatched"
                    : "Pre-departure"}
                {openEventIncidents.length > 0
                  ? ` · ${openEventIncidents.length} open report(s)`
                  : ""}
              </p>
              <button
                type="button"
                onClick={() => setWorkspaceTab("dispatch")}
                className="inline-flex items-center gap-1 text-xs font-semibold text-foreground hover:underline"
              >
                <span>Open Dispatch &amp; Returns</span>
                <ArrowRight className="size-3" aria-hidden="true" />
              </button>
            </Card>
          </div>

          <div className="dashboard-surfaces">
            <Card className="relative overflow-hidden p-5 space-y-2 text-xs">
              <div className="font-semibold text-foreground">Client Approval Record (Read-Only)</div>
              <p className="text-muted-foreground">“{order.approvalNote}”</p>
              {eventSummary && eventSummary.readiness.unmetRequirements.length > 0 && (
                <div className="pt-1 text-amber-600 dark:text-amber-400">
                  Unmet requirements: {eventSummary.readiness.unmetRequirements.join(" · ")}
                </div>
              )}
            </Card>
          </div>
        </div>
      )
    }

          {/* TAB 2: MOOD BOARD (Read-Only) */}
          {workspaceTab === "mood-board" && (
            approvedBoardBrief ? (
              <div className="em-canvas-wrap min-w-0">
                <MoodBoardCanvas
                  key={`${order.eventId}:${resolvedBoardId ?? ""}`}
                  boardId={resolvedBoardId}
                  brief={approvedBoardBrief}
                  update={() => { }}
                  readOnly
                  selected={boardSelectedPinId}
                  onSelect={setBoardSelectedPinId}
                  onDropItem={() => { }}
                  shelf={[]}
                  onAddShelf={() => { }}
                  fullScreen={boardFullScreen}
                  onPresent={() => setBoardFullScreen(true)}
                  onExitFullScreen={() => setBoardFullScreen(false)}
                  palette={registeredPitchTheme(approvedBoardBrief)?.palette}
                  themeName={themeByName(approvedBoardBrief.theme)?.name}
                />
              </div>
            ) : (
              <Card className="p-8 text-center space-y-2">
                <p className="text-sm font-semibold text-foreground">
                  No approved mood board available for this event
                </p>
                <p className="text-xs text-muted-foreground">
                  The Event Manager has not attached an approved mood board to {order.eventTitle} yet.
                </p>
              </Card>
            )
          )}

          {/* TAB 4: CREW & SCHEDULING */}
          {
            workspaceTab === "crew" && (
              <PersonnelDeploymentModule
                key={order.eventId}
                actor={actor}
                initialEventId={order.eventId}
                initialJobId={embeddedJobId}
                embedded
                onNavigate={handleEmbeddedNavigate}
                onOpenModule={() =>
                  onNavigate("module-crew-scheduling", { eventId: order.eventId })
                }
              />
            )
          }

          {/* TAB 5: PRODUCTION */}
          {
            workspaceTab === "production" && (
              <CustomFabricationModule
                key={`${order.eventId}:production`}
                actor={actor}
                mode="production"
                initialEventId={order.eventId}
                initialJobId={embeddedJobId}
                embedded
                onNavigate={handleEmbeddedNavigate}
                onOpenModule={() =>
                  onNavigate("module-production", { eventId: order.eventId })
                }
              />
            )
          }

          {/* TAB 6: VERIFICATION */}
          {
            workspaceTab === "verification" && (
              <CustomFabricationModule
                key={`${order.eventId}:verification`}
                actor={actor}
                mode="verification"
                initialEventId={order.eventId}
                initialJobId={embeddedJobId}
                embedded
                onNavigate={handleEmbeddedNavigate}
                onOpenModule={() =>
                  onNavigate("module-verification", { eventId: order.eventId })
                }
              />
            )
          }

          {/* TAB 7: DISPATCH & RETURNS */}
          {
            workspaceTab === "dispatch" && (
              <DispatchReturnsModule
                key={order.eventId}
                actor={actor}
                initialEventId={order.eventId}
                initialSubView={embeddedDispatchSubView}
                embedded
                onNavigate={handleEmbeddedNavigate}
                onOpenModule={() =>
                  onNavigate("module-dispatch-returns", {
                    eventId: order.eventId,
                    subView: embeddedDispatchSubView,
                  })
                }
              />
            )
          }

          {/* TAB 8: DAMAGE & MISSING */}
          {
            workspaceTab === "damage" && (
              <DamageMissingReportsModule
                key={order.eventId}
                actor={actor}
                initialEventId={order.eventId}
                initialReportId={embeddedReportId}
                embedded
                onNavigate={handleEmbeddedNavigate}
                onOpenModule={() =>
                  onNavigate("module-damage-missing-reports", {
                    eventId: order.eventId,
                  })
                }
              />
            )
          }

          {
            workspaceTab === "assets" && (
              <div className="dashboard-surfaces space-y-6">
                <Card className="p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold text-foreground">Stock Assets</h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Available stock is allocated at event approval. Shortages appear in Replenishment.
                      </p>
                    </div>
                    {openEventDeficits.length > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => onNavigate("module-replenishment-deficits", { eventId: order.eventId })}
                      >
                        Open Replenishment
                      </Button>
                    )}
                  </div>
                  {stockAssets.length === 0 ? (
                    <p className="mt-4 text-sm text-muted-foreground">No stock assets requested for this event.</p>
                  ) : (
                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full min-w-[32rem] text-left text-sm">
                        <thead className="border-b border-line text-xs text-muted-foreground">
                          <tr>
                            <th scope="col" className="py-3 pr-4 font-medium">Asset</th>
                            <th scope="col" className="py-3 pr-4 font-medium">Approved requested</th>
                            <th scope="col" className="py-3 pr-4 font-medium">Allocated</th>
                            <th scope="col" className="py-3 font-medium">Deficit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {stockAssets.map((line) => (
                            <tr key={line.assetId}>
                              <th scope="row" className="py-3 pr-4 text-left font-medium">
                                <div className="flex items-center gap-3">
                                  <Visual src={line.image} label={line.name} icon={Box} fit="contain" className="size-10 shrink-0 rounded-md [&_img]:p-1" />
                                  <div>
                                    <div>{line.name}</div>
                                    <div className="text-xs font-normal text-muted-foreground">{line.assetCode} · {line.category}</div>
                                  </div>
                                </div>
                              </th>
                              <td className="py-3 pr-4 tabular-nums">{line.approvedRequestedQty} {line.unit}</td>
                              <td className="py-3 pr-4 tabular-nums">{line.allocatedQty}</td>
                              <td className="py-3">
                                {line.deficitQty > 0 ? (
                                  <Badge tone="danger">Short by {line.deficitQty}</Badge>
                                ) : line.allocatedQty < line.approvedRequestedQty ? (
                                  <Badge tone="neutral">Awaiting allocation</Badge>
                                ) : (
                                  <span className="text-muted-foreground">None</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Card>

                <Card className="p-6">
                  <div>
                    <h3 className="text-base font-bold text-foreground">Custom Fabrication</h3>
                    <p className="mt-1 text-xs text-muted-foreground">Approved custom pieces and their production status.</p>
                  </div>
                  {order.customSpecs.length === 0 ? (
                    <p className="mt-4 text-sm text-muted-foreground">No custom fabrication items requested for this event.</p>
                  ) : (
                    <ul className="mt-4 divide-y divide-line">
                      {order.customSpecs.map((spec) => {
                        const job = eventFabJobs.find((candidate) => candidate.customItemId === spec.id)
                        return (
                          <li key={spec.id} className="flex items-start gap-3 py-3">
                            <Visual src={spec.referenceImages[0]} label={spec.name} icon={Hammer} className="size-12 shrink-0 rounded-md" />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                                <span>{spec.name}</span>
                                <Badge tone="info">{spec.requestedQty} requested</Badge>
                                {job && <Badge tone="neutral">{job.status}</Badge>}
                              </div>
                              <div className="mt-1.5 grid grid-cols-1 gap-x-8 gap-y-1 text-xs md:grid-cols-2">
                                <div className="min-w-0 space-y-1">
                                  <p className="break-words text-muted-foreground">
                                    <span className="font-semibold text-foreground">Dimensions:</span> {spec.dimensions || "Not specified"}
                                  </p>
                                  <p className="break-words text-muted-foreground">
                                    <span className="font-semibold text-foreground">Colors:</span> {spec.colors || "Not specified"}
                                  </p>
                                </div>
                                <div className="min-w-0 space-y-1">
                                  <p className="break-words text-muted-foreground">
                                    <span className="font-semibold text-foreground">Materials:</span> {spec.materials || "Not specified"}
                                  </p>
                                  <p className="break-words text-muted-foreground">
                                    <span className="font-semibold text-foreground">Finish:</span> {spec.finish || "Not specified"}
                                  </p>
                                </div>
                              </div>
                              <p className="mt-1 break-words text-xs text-muted-foreground">
                                <span className="font-semibold text-foreground">Build instructions:</span> {spec.buildInstructions || "Not specified"}
                              </p>
                            </div>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </Card>

                <Card className="p-6 sm:p-8">
                  <div className="mb-7">
                    <p className="text-[11px] font-semibold uppercase text-muted-foreground">The extras</p>
                    <h3 className="mt-2.5 text-base font-semibold text-foreground">Rentals &amp; technical services</h3>
                    <p className="mt-1.5 text-[13px] text-foreground">Rental suppliers, booking references, and notes recorded for this event.</p>
                  </div>
                  {order.rentals.length > 0 ? (
                    <ul className="divide-y divide-line">
                      {order.rentals.map((rental) => (
                        <li key={rental.id} className="py-4">
                          <p className="break-words text-sm font-medium text-foreground">{rental.vendorName || rental.itemName}</p>
                          <p className="mt-1 break-words text-xs text-muted-foreground">
                            {rental.category}
                            {rental.bookingReference ? ` · Booking ref: ${rental.bookingReference}` : ""}
                          </p>
                          {rental.notes?.trim() && (
                            <p className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-elev px-3 py-2.5 text-xs leading-relaxed text-foreground">
                              {rental.notes}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">No rental suppliers discussed yet.</p>
                  )}
                </Card>
              </div>
            )
          }
    </div>
  )
}
