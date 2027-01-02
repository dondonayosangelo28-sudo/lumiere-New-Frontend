import { useEffect, useMemo, useRef, useState } from "react"
import {
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Copy,
  ImageOff,
  Package,
  Search,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react"
import { SelectField } from "../../../components/admin/AdminKit"
import Drawer from "../../../components/overlay/Drawer"
import FullscreenPhotoViewer from "../../../components/overlay/FullscreenPhotoViewer"
import Modal from "../../../components/overlay/Modal"
import DatePicker from "../../../components/ui/DatePicker"
import ExportMenu from "../../../components/ui/ExportMenu"
import { getCheckpointPhotos } from "../../ground-crew/reference-photos"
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
  allocateIncidentToTrip,
  getOperationsPersistenceWarning,
  getTripItemDamageSummary,
  OPERATIONS_PERSISTENCE_WARNING_TEXT,
  reconcileLegacyIncidentInventory,
  reconcileLegacyReturnManually,
  resolveFieldIncidentReport,
  retryPersistOperationsStore,
  useOperationsStore,
  type FieldIncidentReport,
  type LegacyInventoryReconciliationDecision,
  type OperationsNavigationContext,
  type OpsActor,
  type WarehouseOrderRequest,
} from "../../../operations/store"
import { Visual, fmtStamp, textareaCls } from "../../event-manager/shared"
import { notifyMutationResult, useNotify } from "../warehouse-shared"
import {
  extractManilaDateKey,
  formatManilaMonthDay,
  formatManilaShortDate,
  getManilaTodayKey,
  shiftManilaDateKey,
} from "./crewSchedulingUtils"

type TabKey = "Reports" | "Summary"
type RangeKey = "Today" | "Last 7 days" | "This month" | "Custom"
type DamageDisplayStatus =
  | "Waiting for validation"
  | "Reported"
  | "Validated"
  | "Rejected"
type StatusFilterKey = "All statuses" | DamageDisplayStatus

const REPORT_STATUSES: DamageDisplayStatus[] = [
  "Waiting for validation",
  "Reported",
  "Validated",
  "Rejected",
]

const REJECT_REASONS = [
  "Still usable",
  "Wrong item",
  "Counted twice",
  "Other",
] as const

function displayReportType(type: FieldIncidentReport["reportType"]): "Damaged" | "Missing" {
  return type === "Damage" ? "Damaged" : "Missing"
}

function displayReportSource(
  report: FieldIncidentReport,
): "Return check-in" | "Onsite report" {
  if (
    report.reportSource === "auto-return-checklist" ||
    report.checkpoint === "Warehouse Arrival"
  ) {
    return "Return check-in"
  }
  return "Onsite report"
}

function getReturnedTimestamp(
  report: FieldIncidentReport,
  order: WarehouseOrderRequest | undefined,
): string | undefined {
  if (order?.returnChecklist?.submittedAt) {
    return order.returnChecklist.submittedAt
  }
  if (order?.warehouseArrival?.submittedAt) {
    return order.warehouseArrival.submittedAt
  }
  if (
    report.checkpoint === "Warehouse Arrival" ||
    report.reportSource === "auto-return-checklist" ||
    report.reportSource === "legacy-unknown" ||
    !report.reportSource
  ) {
    return report.submittedAt
  }
  if (order?.warehouseClosed) {
    return order.closedAt ?? report.submittedAt
  }
  return undefined
}

function getReportDisplayStatus(
  report: FieldIncidentReport,
  order: WarehouseOrderRequest | undefined,
): DamageDisplayStatus {
  if (report.resolutionStatus === "Resolved") {
    return report.resolutionType === "Recovered" ? "Rejected" : "Validated"
  }
  return getReturnedTimestamp(report, order)
    ? "Waiting for validation"
    : "Reported"
}

function statusBadgeTone(
  status: DamageDisplayStatus,
): "warning" | "info" | "success" | "danger" {
  if (status === "Validated") return "success"
  if (status === "Rejected") return "danger"
  if (status === "Waiting for validation") return "warning"
  return "info"
}

function statusDotClass(status: DamageDisplayStatus): string {
  if (status === "Validated") return "bg-emerald-400"
  if (status === "Rejected") return "bg-rose-400"
  if (status === "Waiting for validation") return "bg-amber-400"
  return "bg-sky-400"
}

function ReportStatusBadge({ status }: { status: DamageDisplayStatus }) {
  return (
    <Badge tone={statusBadgeTone(status)}>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden
          className={cx("size-1.5 rounded-full", statusDotClass(status))}
        />
        {status}
      </span>
    </Badge>
  )
}

function formatFullManilaDate(dateKey: string): string {
  if (!dateKey) return ""
  const ms = Date.parse(`${dateKey}T12:00:00+08:00`)
  if (!Number.isFinite(ms)) return dateKey
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(ms))
}

function formatFullMonthDay(dateKey: string): string {
  if (!dateKey) return ""
  const ms = Date.parse(`${dateKey}T12:00:00+08:00`)
  if (!Number.isFinite(ms)) return dateKey
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    month: "long",
    day: "numeric",
  }).format(new Date(ms))
}

function parseSavedRejection(notes?: string): {
  reason: string
  note?: string
} {
  const raw = (notes ?? "").trim()
  if (!raw) return { reason: "Recovered" }
  const dashIdx = raw.indexOf(" — ")
  if (dashIdx > 0) {
    return {
      reason: raw.slice(0, dashIdx).trim(),
      note: raw.slice(dashIdx + 3).trim() || undefined,
    }
  }
  for (const preset of REJECT_REASONS) {
    if (raw.startsWith(`${preset}:`)) {
      return {
        reason: preset,
        note: raw.slice(preset.length + 1).trim() || undefined,
      }
    }
  }
  return { reason: raw }
}

function getReportDateKey(r: FieldIncidentReport): string {
  return extractManilaDateKey(r.submittedAt)
}

export default function DamageMissingReportsModule({
  actor,
  initialEventId,
  initialReportId,
  embedded = false,
  onNavigate,
  onOpenModule,
}: {
  actor: OpsActor
  initialEventId?: string
  initialReportId?: string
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
  const monthStartKey = `${todayKey.slice(0, 8)}01`

  const [tab, setTab] = useState<TabKey>("Reports")
  const [detailId, setDetailId] = useState<string | null>(
    () => initialReportId ?? null,
  )
  const [query, setQuery] = useState("")
  const [statusFilter, setStatusFilter] =
    useState<StatusFilterKey>("All statuses")
  const [typeFilter, setTypeFilter] = useState<
    "All types" | "Damaged" | "Missing"
  >("All types")
  const [eventFilter, setEventFilter] = useState(initialEventId ?? "")
  const [sourceFilter, setSourceFilter] = useState<
    "All sources" | "Onsite report" | "Return check-in"
  >("All sources")
  const [range, setRange] = useState<RangeKey>("This month")
  const [customFrom, setCustomFrom] = useState(monthStartKey)
  const [customTo, setCustomTo] = useState(todayKey)
  const [validatedOnly, setValidatedOnly] = useState(false)

  useEffect(() => {
    if (initialEventId !== undefined) setEventFilter(initialEventId)
    if (embedded) {
      setDetailId(initialReportId ?? null)
      setRejectModalOpen(false)
      setQuery("")
      setStatusFilter("All statuses")
      setTypeFilter("All types")
      setSourceFilter("All sources")
      setTab("Reports")
    }
  }, [embedded, initialEventId, initialReportId])

  useEffect(() => {
    if (initialReportId) {
      setTab("Reports")
      setDetailId(initialReportId)
      const target = state.incidentReports.find((r) => r.id === initialReportId)
      if (target) {
        const d = getReportDateKey(target)
        if (d && d < monthStartKey) {
          setRange("Custom")
          setCustomFrom(d)
          setCustomTo(todayKey)
        }
      }
    }
  }, [initialReportId, monthStartKey, state.incidentReports, todayKey])

  const effectiveEventId = embedded ? (initialEventId ?? "") : eventFilter

  const chooseRange = (nextRange: RangeKey) => {
    setRange(nextRange)
    if (nextRange === "Custom") {
      setCustomFrom(monthStartKey)
      setCustomTo(todayKey)
    }
  }

  const rangeBounds = useMemo(() => {
    if (range === "Today") return { start: todayKey, end: todayKey }
    if (range === "Last 7 days") {
      return { start: shiftManilaDateKey(todayKey, -6), end: todayKey }
    }
    if (range === "This month") {
      return { start: monthStartKey, end: todayKey }
    }
    return {
      start: customFrom <= customTo ? customFrom : customTo,
      end: customFrom <= customTo ? customTo : customFrom,
    }
  }, [customFrom, customTo, monthStartKey, range, todayKey])

  const eventMap = useMemo(
    () => new Map(state.orderRequests.map((o) => [o.eventId, o])),
    [state.orderRequests],
  )

  const scopedReports = useMemo(() => {
    if (embedded) {
      return effectiveEventId
        ? state.incidentReports.filter((r) => r.eventId === effectiveEventId)
        : []
    }
    if (!effectiveEventId) return state.incidentReports
    return state.incidentReports.filter((r) => r.eventId === effectiveEventId)
  }, [effectiveEventId, embedded, state.incidentReports])

  const allScopedCounts = useMemo(() => {
    const counts: Record<DamageDisplayStatus, number> = {
      "Waiting for validation": 0,
      Reported: 0,
      Validated: 0,
      Rejected: 0,
    }
    const base = embedded ? scopedReports : state.incidentReports
    for (const r of base) {
      const st = getReportDisplayStatus(r, eventMap.get(r.eventId))
      counts[st] += 1
    }
    return {
      all: base.length,
      counts,
      waiting: counts["Waiting for validation"],
    }
  }, [embedded, eventMap, scopedReports, state.incidentReports])

  const filteredReports = useMemo(() => {
    if (embedded) return scopedReports
    const q = query.trim().toLowerCase()
    return scopedReports.filter((r) => {
      const order = eventMap.get(r.eventId)
      const st = getReportDisplayStatus(r, order)
      if (statusFilter !== "All statuses" && st !== statusFilter) return false
      if (
        typeFilter !== "All types" &&
        displayReportType(r.reportType) !== typeFilter
      ) {
        return false
      }
      if (
        sourceFilter !== "All sources" &&
        displayReportSource(r) !== sourceFilter
      ) {
        return false
      }
      const d = getReportDateKey(r)
      if (rangeBounds.start && d && d < rangeBounds.start) return false
      if (rangeBounds.end && d && d > rangeBounds.end) return false
      if (
        q &&
        !`${r.id} ${r.itemName} ${r.itemCode} ${r.eventTitle} ${r.submittedByName} ${r.description}`
          .toLowerCase()
          .includes(q)
      ) {
        return false
      }
      return true
    })
  }, [
    embedded,
    eventMap,
    query,
    rangeBounds.end,
    rangeBounds.start,
    scopedReports,
    sourceFilter,
    statusFilter,
    typeFilter,
  ])

  const summaryReports = useMemo(() => {
    return scopedReports.filter((r) => {
      const d = getReportDateKey(r)
      if (rangeBounds.start && d && d < rangeBounds.start) return false
      if (rangeBounds.end && d && d > rangeBounds.end) return false
      const st = getReportDisplayStatus(r, eventMap.get(r.eventId))
      if (validatedOnly && st !== "Validated") return false
      return true
    })
  }, [
    eventMap,
    rangeBounds.end,
    rangeBounds.start,
    scopedReports,
    validatedOnly,
  ])

  const summaryData = useMemo(() => {
    const summarize = (reports: FieldIncidentReport[]) => {
      let damaged = 0
      let missing = 0
      let totalUnits = 0
      let validated = 0
      let rejected = 0
      let waiting = 0
      for (const r of reports) {
        const st = getReportDisplayStatus(r, eventMap.get(r.eventId))
        if (r.reportType === "Damage") damaged += r.quantity
        else missing += r.quantity
        totalUnits += r.quantity
        if (st === "Validated") validated += r.quantity
        else if (st === "Rejected") rejected += r.quantity
        else waiting += r.quantity
      }
      return { damaged, missing, totalUnits, validated, rejected, waiting }
    }

    const totals = summarize(summaryReports)

    const itemGroupsMap = new Map<string, FieldIncidentReport[]>()
    const eventGroupsMap = new Map<string, FieldIncidentReport[]>()
    for (const r of summaryReports) {
      itemGroupsMap.set(r.itemName, [
        ...(itemGroupsMap.get(r.itemName) ?? []),
        r,
      ])
      eventGroupsMap.set(r.eventTitle, [
        ...(eventGroupsMap.get(r.eventTitle) ?? []),
        r,
      ])
    }

    const byItem = [...itemGroupsMap.entries()].map(([name, list]) => ({
      name,
      ...summarize(list),
    }))
    const byEvent = [...eventGroupsMap.entries()].map(([name, list]) => ({
      name,
      ...summarize(list),
    }))
    const topItems = byItem
      .map((g) => ({ name: g.name, value: g.totalUnits }))
      .filter((x) => x.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 5)

    return { totals, byItem, byEvent, topItems }
  }, [eventMap, summaryReports])

  const eventFilterOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const o of state.orderRequests) map.set(o.eventId, o.eventTitle)
    for (const r of state.incidentReports) {
      if (!map.has(r.eventId)) map.set(r.eventId, r.eventTitle)
    }
    return [...map.entries()].map(([value, label]) => ({ value, label }))
  }, [state.incidentReports, state.orderRequests])

  const hasActiveFilters =
    query.length > 0 ||
    statusFilter !== "All statuses" ||
    typeFilter !== "All types" ||
    (!embedded && Boolean(eventFilter)) ||
    sourceFilter !== "All sources" ||
    range !== "This month"

  const clearFilters = () => {
    setQuery("")
    setStatusFilter("All statuses")
    setTypeFilter("All types")
    if (!embedded) setEventFilter("")
    setSourceFilter("All sources")
    setRange("This month")
    setCustomFrom(monthStartKey)
    setCustomTo(todayKey)
  }

  const exportReports = tab === "Summary" ? summaryReports : filteredReports

  const downloadReportsCsv = () => {
    const rows = [
      [
        "Submitted",
        "Item",
        "Quantity",
        "Type",
        "Event",
        "Source",
        "Reporter",
        "Status",
        "Rejection reason",
        "Crew note",
      ],
      ...exportReports.map((r) => {
        const st = getReportDisplayStatus(r, eventMap.get(r.eventId))
        return [
          r.submittedAt,
          r.itemName,
          String(r.quantity),
          displayReportType(r.reportType),
          r.eventTitle,
          displayReportSource(r),
          r.submittedByName,
          st,
          st === "Rejected" ? (r.resolutionNotes ?? "") : "",
          r.description,
        ]
      }),
    ]
    const csv = rows
      .map((row) =>
        row
          .map((val) => `"${String(val ?? "").replace(/"/g, '""')}"`)
          .join(","),
      )
      .join("\r\n")
    const link = document.createElement("a")
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    )
    link.href = url
    link.download = `lumiere-damage-and-missing-${todayKey}.csv`
    link.click()
    URL.revokeObjectURL(url)
    notify("Report CSV downloaded.")
  }

  const printReportsPdf = () => {
    const win = window.open("", "_blank")
    if (!win) {
      notify("Allow pop-ups to open the print view.")
      return
    }
    const isValidatedSummary = tab === "Summary" && validatedOnly
    const body = exportReports
      .map((r) => {
        const st = getReportDisplayStatus(r, eventMap.get(r.eventId))
        return `<tr><td>${fmtStamp(r.submittedAt)}</td><td>${r.itemName}</td><td>${r.quantity}</td><td>${displayReportType(r.reportType)}</td><td>${r.eventTitle}</td><td>${displayReportSource(r)}</td><td>${r.submittedByName}</td><td>${st}</td></tr>`
      })
      .join("")
    win.document.write(
      `<html><head><title>LUMIÈRE damage and missing report</title><style>body{font:12px Arial,sans-serif;padding:28px;color:#222}h1{font:22px Arial,sans-serif;margin:0 0 8px}table{border-collapse:collapse;width:100%;margin-top:16px}th,td{border:1px solid #ddd;padding:8px;text-align:left}th{background:#f3f4f6}</style></head><body><h1>LUMIÈRE · Damage and Missing</h1><p>Submitted ${rangeBounds.start} – ${rangeBounds.end} · ${exportReports.length} reports${isValidatedSummary ? " · Validated only" : ""}</p><table><thead><tr><th>Submitted</th><th>Item</th><th>Quantity</th><th>Type</th><th>Event</th><th>Source</th><th>Reporter</th><th>Status</th></tr></thead><tbody>${body}</tbody></table><script>window.onload=()=>window.print()</script></body></html>`,
    )
    win.document.close()
  }

  const detailReport = detailId
    ? state.incidentReports.find((r) => r.id === detailId) ?? null
    : null
  const detailOrder = detailReport
    ? eventMap.get(detailReport.eventId)
    : undefined
  const detailStatus = detailReport
    ? getReportDisplayStatus(detailReport, detailOrder)
    : null
  const detailEventDateKey = detailOrder?.startDateTime
    ? extractManilaDateKey(detailOrder.startDateTime)
    : ""

  const [rejectModalOpen, setRejectModalOpen] = useState(false)
  const [validateModalOpen, setValidateModalOpen] = useState(false)
  const [validateError, setValidateError] = useState<string | null>(null)
  const [validatePendingSave, setValidatePendingSave] = useState(false)
  const [validateSaving, setValidateSaving] = useState(false)
  const validateLock = useRef(false)

  useEffect(() => {
    setRejectModalOpen(false)
    setValidateModalOpen(false)
    setValidateError(null)
    setValidatePendingSave(false)
    setValidateSaving(false)
    validateLock.current = false
  }, [detailId])

  const canValidateDetail =
    Boolean(detailReport) &&
    detailStatus === "Waiting for validation"
  const canRejectDetail =
    Boolean(detailReport) &&
    (detailStatus === "Waiting for validation" ||
      detailStatus === "Reported")

  const closeValidateModal = () => {
    if (validateSaving) return
    setValidateModalOpen(false)
    setValidateError(null)
    setValidatePendingSave(false)
  }

  const handleConfirmValidate = async () => {
    if (!detailReport || validateLock.current) return
    if (!validatePendingSave && !canValidateDetail) return
    validateLock.current = true
    setValidateSaving(true)
    setValidateError(null)
    try {
      if (validatePendingSave) {
        const retryRes = await retryPersistOperationsStore()
        if (!retryRes.ok) {
          setValidateError(retryRes.error)
          notify(retryRes.error, "error")
          return
        }
        notify(`${detailReport.itemName} validated.`, "success")
        setValidateModalOpen(false)
        setValidatePendingSave(false)
        setValidateError(null)
        setDetailId(null)
        return
      }

      const res = (await resolveFieldIncidentReport(actor, detailReport.id, {
        resolutionType: "Approved Write-off",
        resolutionNotes: `Validated ${displayReportType(detailReport.reportType).toLowerCase()} report.`,
      })) as {
        ok: boolean
        error?: string
        alreadyResolved?: boolean
        savedToStorage?: boolean
        persistenceWarning?: string
      }

      if (!res.ok) {
        const errMsg = res.error || "Could not validate report."
        setValidateError(errMsg)
        notifyMutationResult(notify, res)
        return
      }

      if (res.savedToStorage === false || getOperationsPersistenceWarning()) {
        const warnMsg =
          res.persistenceWarning ||
          getOperationsPersistenceWarning() ||
          OPERATIONS_PERSISTENCE_WARNING_TEXT
        setValidatePendingSave(true)
        setValidateError(warnMsg)
        notify(warnMsg, "error")
        return
      }

      notifyMutationResult(
        notify,
        res,
        res.alreadyResolved
          ? `${detailReport.itemName} was already validated.`
          : `${detailReport.itemName} validated.`,
      )
      setValidateModalOpen(false)
      setValidatePendingSave(false)
      setValidateError(null)
      setDetailId(null)
    } finally {
      validateLock.current = false
      setValidateSaving(false)
    }
  }

  return (
    <div className="space-y-5">
      {!embedded && (
        <PageHeader
          crumbs={["Warehouse Operations", "Condition Review"]}
          title="Damage & Missing"
          subtitle="Review reports from the onsite crew and validate them."
          actions={
            <ExportMenu
              label="Export Report"
              variant="outline"
              onExportPdf={printReportsPdf}
              onExportCsv={downloadReportsCsv}
            />
          }
        />
      )}

      {actor.role === "Warehouse Operations Manager" && state.orderRequests
        .filter(order => !order.warehouseClosed && order.stockLines.some(
          line => line.loadedQty > 0 && line.legacyReturnUncertain,
        ))
        .map(order => <ReturnConflict key={order.eventId} actor={actor} order={order} />)}

      <div className="dashboard-surfaces space-y-4">
        <Card className="overflow-hidden">
          {!embedded && (
            <div
              role="tablist"
              aria-label="Damage and missing views"
              className="flex items-center gap-6 border-b border-line px-4 sm:px-5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === "Reports"}
                onClick={() => setTab("Reports")}
                className={cx(
                  "inline-flex items-center gap-2 border-b-2 py-3.5 text-xs font-semibold transition-colors",
                  tab === "Reports"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                <span>Reports</span>
                {allScopedCounts.waiting > 0 && (
                  <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-elev px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-foreground">
                    {allScopedCounts.waiting}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "Summary"}
                onClick={() => setTab("Summary")}
                className={cx(
                  "inline-flex items-center gap-2 border-b-2 py-3.5 text-xs font-semibold transition-colors",
                  tab === "Summary"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                <span>Summary</span>
              </button>
            </div>
          )}

          {embedded || tab === "Reports" ? (
            <div className="space-y-4 p-4 sm:p-5">
              {!embedded && (
                <>
              {/* Row 1: Search + Type + Event + Source */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative min-w-[220px] flex-1">
                  <Search
                    size={14}
                    aria-hidden
                    className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search item, event or reporter"
                    aria-label="Search reports"
                    className="h-9! pl-9! text-xs!"
                  />
                </div>

                <div className="w-full sm:w-36">
                  <SelectField
                    label="Filter report type"
                    value={typeFilter}
                    onChange={(v) =>
                      setTypeFilter(v as "All types" | "Damaged" | "Missing")
                    }
                  >
                    <option value="All types">All types</option>
                    <option value="Damaged">Damaged</option>
                    <option value="Missing">Missing</option>
                  </SelectField>
                </div>

                {!embedded && (
                  <div className="w-full sm:w-52">
                    <SelectField
                      label="Filter event"
                      value={eventFilter}
                      onChange={setEventFilter}
                    >
                      <option value="">All events</option>
                      {eventFilterOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </SelectField>
                  </div>
                )}

                <div className="w-full sm:w-44">
                  <SelectField
                    label="Filter source"
                    value={sourceFilter}
                    onChange={(v) =>
                      setSourceFilter(
                        v as "All sources" | "Onsite report" | "Return check-in",
                      )
                    }
                  >
                    <option value="All sources">All sources</option>
                    <option value="Onsite report">Onsite report</option>
                    <option value="Return check-in">Return check-in</option>
                  </SelectField>
                </div>
              </div>

              {/* Row 2: Date Presets */}
              <div className="flex flex-wrap items-center gap-2">
                {(
                  ["Today", "Last 7 days", "This month", "Custom"] as RangeKey[]
                ).map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={range === r}
                    onClick={() => chooseRange(r)}
                    className={cx(
                      "rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                      range === r
                        ? "border-primary/45 bg-primary/15 text-foreground"
                        : "border-line bg-elev/40 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {r}
                  </button>
                ))}
                {range === "Custom" && (
                  <div className="flex flex-wrap items-center gap-2 pl-1">
                    <DatePicker
                      aria-label="From date"
                      value={customFrom}
                      max={customTo}
                      today={todayKey}
                      onChange={setCustomFrom}
                      className="w-40 sm:w-44"
                    />
                    <span className="text-xs text-muted-foreground">to</span>
                    <DatePicker
                      aria-label="To date"
                      value={customTo}
                      min={customFrom}
                      max={todayKey}
                      today={todayKey}
                      onChange={setCustomTo}
                      className="w-40 sm:w-44"
                    />
                  </div>
                )}
              </div>

              {/* Attention Line */}
              {allScopedCounts.waiting > 0 && (
                <p className="flex items-center gap-2 text-xs text-amber-300">
                  <span
                    aria-hidden
                    className="size-2 rounded-full bg-amber-400"
                  />
                  {allScopedCounts.waiting}{" "}
                  {allScopedCounts.waiting === 1 ? "report" : "reports"} waiting
                  for validation
                </p>
              )}

              {/* Row 3: Status Counts + Clear filters */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="group"
                  aria-label="Filter reports by status"
                  className="flex flex-wrap items-center gap-2"
                >
                  <button
                    type="button"
                    aria-pressed={statusFilter === "All statuses"}
                    onClick={() => setStatusFilter("All statuses")}
                    className={cx(
                      "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                      statusFilter === "All statuses"
                        ? "border-primary/45 bg-primary/15 text-foreground"
                        : "border-line bg-card text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span
                      aria-hidden
                      className="size-2 rounded-full bg-foreground/60"
                    />
                    <span>All</span>
                    <strong className="font-semibold tabular-nums">
                      {allScopedCounts.all}
                    </strong>
                  </button>

                  {REPORT_STATUSES.map((st) => {
                    const count = allScopedCounts.counts[st]
                    const active = statusFilter === st
                    return (
                      <button
                        key={st}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setStatusFilter((cur) =>
                            cur === st ? "All statuses" : st,
                          )
                        }
                        className={cx(
                          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                          active
                            ? "border-primary/45 bg-primary/15 text-foreground"
                            : count === 0
                              ? "border-line/60 bg-card/50 text-muted-foreground/60 hover:text-foreground"
                              : "border-line bg-card text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <span
                          aria-hidden
                          className={cx(
                            "size-2 rounded-full",
                            statusDotClass(st),
                          )}
                        />
                        <span>{st}</span>
                        <strong className="font-semibold tabular-nums">
                          {count}
                        </strong>
                      </button>
                    )
                  })}
                </div>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
                  >
                    Clear filters
                  </button>
                )}
              </div>
                </>
              )}

              {/* Report Rows (Image 9) */}
              {filteredReports.length === 0 ? (
                <div className="rounded-xl border border-line bg-elev/25 px-6 py-12 text-center">
                  <ClipboardCheck
                    size={24}
                    className="mx-auto text-muted-foreground/60"
                    aria-hidden
                  />
                  <p className="mt-2 text-sm font-semibold text-foreground">
                    {embedded
                      ? "No damage or missing reports for this event"
                      : statusFilter !== "All statuses" &&
                          allScopedCounts.counts[statusFilter] === 0
                        ? "No reports with this status"
                        : "No reports match these filters"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {embedded
                      ? "Reports submitted from onsite monitoring or return check-in for this event will appear here."
                      : "Change the filters or try another search."}
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-line border-t border-line">
                  {filteredReports.map((rep) => {
                    const order = eventMap.get(rep.eventId)
                    const st = getReportDisplayStatus(rep, order)
                    const src = displayReportSource(rep)
                    const eventDate = order?.startDateTime
                      ? formatManilaShortDate(
                        extractManilaDateKey(order.startDateTime),
                      )
                      : ""
                    return (
                      <button
                        key={rep.id}
                        type="button"
                        onClick={() => setDetailId(rep.id)}
                        className="grid w-full grid-cols-1 items-center gap-3 px-2 py-4 text-left transition-colors hover:bg-elev/25 sm:px-3 lg:grid-cols-[36px_minmax(150px,1.25fr)_minmax(160px,1.35fr)_144px_142px_188px_20px]"
                      >
                        <span
                          aria-hidden
                          className={cx(
                            "grid size-9 shrink-0 place-items-center rounded-lg border border-line",
                            rep.reportType === "Damage"
                              ? "bg-amber-500/10 text-amber-400"
                              : "bg-sky-500/10 text-sky-400",
                          )}
                        >
                          {rep.reportType === "Damage" ? (
                            <ShieldCheck size={16} />
                          ) : (
                            <Package size={16} />
                          )}
                        </span>

                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-foreground sm:text-sm">
                            {rep.itemName}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {rep.quantity}{" "}
                            {rep.quantity === 1 ? "unit" : "units"} ·{" "}
                            {displayReportType(rep.reportType)}
                          </p>
                        </div>

                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-foreground">
                            {rep.eventTitle}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {eventDate || rep.checkpoint}
                          </p>
                        </div>

                        <div className="space-y-1">
                          <div>
                            <Badge
                              tone={
                                src === "Return check-in" ? "warning" : "info"
                              }
                            >
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  aria-hidden
                                  className={cx(
                                    "size-1.5 rounded-full",
                                    src === "Return check-in"
                                      ? "bg-amber-400"
                                      : "bg-sky-400",
                                  )}
                                />
                                {src}
                              </span>
                            </Badge>
                          </div>
                          <p className="truncate text-[11px] text-muted-foreground">
                            {rep.submittedByName}
                          </p>
                        </div>

                        <span className="text-xs tabular-nums text-muted-foreground">
                          {fmtStamp(rep.submittedAt)}
                        </span>

                        <div className="flex items-center lg:justify-start">
                          <ReportStatusBadge status={st} />
                        </div>

                        <ChevronRight
                          size={15}
                          className="justify-self-end text-muted-foreground"
                        />
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
            /* Summary Tab (Image 11) */
            <div className="space-y-5 p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-foreground">
                    Damage and missing summary
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Report counts by item and event for{" "}
                    {formatFullMonthDay(rangeBounds.start)} –{" "}
                    {formatFullManilaDate(rangeBounds.end)}.
                  </p>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={validatedOnly}
                    onChange={(e) => setValidatedOnly(e.target.checked)}
                    className="size-4 rounded border-line accent-primary"
                  />
                  <span>Validated only</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(
                  ["Today", "Last 7 days", "This month", "Custom"] as RangeKey[]
                ).map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={range === r}
                    onClick={() => chooseRange(r)}
                    className={cx(
                      "rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                      range === r
                        ? "border-primary/45 bg-primary/15 text-foreground"
                        : "border-line bg-elev/40 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {r}
                  </button>
                ))}
                {range === "Custom" && (
                  <div className="flex flex-wrap items-center gap-2 pl-1">
                    <DatePicker
                      aria-label="Summary from date"
                      value={customFrom}
                      max={customTo}
                      today={todayKey}
                      onChange={setCustomFrom}
                      className="w-40 sm:w-44"
                    />
                    <span className="text-xs text-muted-foreground">to</span>
                    <DatePicker
                      aria-label="Summary to date"
                      value={customTo}
                      min={customFrom}
                      max={todayKey}
                      today={todayKey}
                      onChange={setCustomTo}
                      className="w-40 sm:w-44"
                    />
                  </div>
                )}
              </div>

              {/* 6 Metric Cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {[
                  {
                    label: "Damaged",
                    value: summaryData.totals.damaged,
                    cls: "text-amber-300",
                  },
                  {
                    label: "Missing",
                    value: summaryData.totals.missing,
                    cls: "text-sky-400",
                  },
                  {
                    label: "Total units",
                    value: summaryData.totals.totalUnits,
                    cls: "text-foreground",
                  },
                  {
                    label: "Validated",
                    value: summaryData.totals.validated,
                    cls: "text-emerald-400",
                  },
                  {
                    label: "Rejected",
                    value: summaryData.totals.rejected,
                    cls: "text-rose-400",
                  },
                  {
                    label: "Waiting",
                    value: summaryData.totals.waiting,
                    cls: "text-amber-300",
                  },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="rounded-xl border border-line bg-elev/25 p-3.5"
                  >
                    <p className="text-xs text-muted-foreground">{s.label}</p>
                    <p
                      className={cx(
                        "mt-2 text-2xl font-semibold tabular-nums",
                        s.cls,
                      )}
                    >
                      {s.value}
                    </p>
                  </div>
                ))}
              </div>

              {/* By item & By event Tables */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <SummaryTable
                  title="By item"
                  firstHeader="Item"
                  rows={summaryData.byItem}
                />
                <SummaryTable
                  title="By event"
                  firstHeader="Event"
                  rows={summaryData.byEvent}
                />
              </div>

              {/* Top items by units */}
              <div className="space-y-3 rounded-xl border border-line bg-elev/20 p-4">
                <h3 className="text-sm font-semibold text-foreground">
                  Top items by units
                </h3>
                {summaryData.topItems.length === 0 ? (
                  <div className="py-3">
                    <p className="text-xs font-semibold text-foreground">
                      No report totals
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Reports will appear here by item.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {summaryData.topItems.map((item) => {
                      const maxVal = Math.max(
                        1,
                        ...summaryData.topItems.map((x) => x.value),
                      )
                      return (
                        <div
                          key={item.name}
                          className="grid grid-cols-[170px_1fr_auto] items-center gap-3 text-xs"
                        >
                          <span className="truncate text-foreground">
                            {item.name}
                          </span>
                          <div className="h-2 overflow-hidden rounded-full bg-elev">
                            <div
                              className="h-full rounded-full bg-primary/85"
                              style={{
                                width: `${Math.max(4, (item.value / maxVal) * 100)}%`,
                              }}
                            />
                          </div>
                          <strong className="tabular-nums text-foreground">
                            {item.value}
                          </strong>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Report Detail Drawer (Images 10 & 12) */}
      <Drawer
        open={detailReport !== null}
        onClose={() => setDetailId(null)}
        title={detailReport?.itemName ?? ""}
        subtitle={
          detailReport
            ? `${detailReport.quantity} ${detailReport.quantity === 1 ? "unit" : "units"
            } · ${displayReportType(detailReport.reportType)}${detailEventDateKey
              ? ` · ${formatFullManilaDate(detailEventDateKey)}`
              : ""
            }`
            : undefined
        }
        eyebrow={
          detailReport
            ? `CREW REPORT · ${detailReport.eventTitle.toUpperCase()}`
            : undefined
        }
        headerClassName="pb-3"
        bodyClassName="overflow-x-hidden pt-0 pb-5"
        footerClassName="border-t border-line pt-4"
        footer={
          detailReport && detailStatus ? (
            embedded ||
            detailStatus === "Validated" ||
            detailStatus === "Rejected" ? (
              <div className="flex w-full items-center justify-end gap-2">
                {embedded && onOpenModule && (
                  <Button variant="outline" onClick={onOpenModule}>
                    Open in Damage &amp; Missing
                  </Button>
                )}
                <Button variant="outline" onClick={() => setDetailId(null)}>
                  Close
                </Button>
              </div>
            ) : (
              <div className="flex w-full items-center justify-end gap-2">
                <Button
                  variant="danger"
                  disabled={!canRejectDetail}
                  onClick={() => setRejectModalOpen(true)}
                  className="disabled:cursor-not-allowed disabled:border disabled:border-danger/30 disabled:bg-danger/15 disabled:text-foreground/45 disabled:opacity-100"
                >
                  Reject
                </Button>
                <Button
                  disabled={!canValidateDetail}
                  onClick={() => {
                    setValidateError(null)
                    setValidatePendingSave(false)
                    setValidateModalOpen(true)
                  }}
                  className="bg-success! text-white! hover:brightness-110 disabled:cursor-not-allowed disabled:border disabled:border-success/30 disabled:bg-success/15! disabled:text-foreground/45! disabled:opacity-100"
                >
                  <CheckCircle2 size={14} />
                  Validate
                </Button>
              </div>
            )
          ) : undefined
        }
      >
        {detailReport && detailStatus && (
          <ReportDrawerBody
            actor={actor}
            report={detailReport}
            order={detailOrder}
            status={detailStatus}
            state={state}
            notify={notify}
            readOnly={embedded}
            rejectOpen={embedded ? false : rejectModalOpen}
            onRejectOpenChange={setRejectModalOpen}
            onClose={() => setDetailId(null)}
            onOpenReplenishment={
              onNavigate
                ? () => {
                  const eid = detailReport.eventId
                  setDetailId(null)
                  onNavigate("module-replenishment-deficits", {
                    eventId: eid,
                  })
                }
                : undefined
            }
          />
        )}
      </Drawer>

      <Modal
        open={validateModalOpen && Boolean(detailReport)}
        onClose={closeValidateModal}
        title="Validate report?"
        compact
      >
        {detailReport && (
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Confirm the details below before approving this report.
            </p>
            <div className="space-y-2 rounded-lg border border-edge bg-elev/50 p-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Item</span>
                <span className="font-semibold text-foreground">{detailReport.itemName}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Reported quantity</span>
                <span className="font-semibold tabular-nums text-foreground">
                  {detailReport.quantity} {detailReport.quantity === 1 ? "unit" : "units"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Report type</span>
                <span className="font-semibold text-foreground">
                  {displayReportType(detailReport.reportType)}
                </span>
              </div>
            </div>
            {validateError && (
              <div
                role="alert"
                className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
              >
                {validateError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={validateSaving}
                onClick={closeValidateModal}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={validateSaving}
                onClick={handleConfirmValidate}
                className="bg-success! text-white! hover:brightness-110 disabled:opacity-60"
              >
                Confirm validation
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}

function SummaryTable({
  title,
  firstHeader,
  rows,
}: {
  title: string
  firstHeader: string
  rows: {
    name: string
    damaged: number
    missing: number
    totalUnits: number
    validated: number
    rejected: number
    waiting: number
  }[]
}) {
  const totals = rows.reduce(
    (acc, r) => ({
      damaged: acc.damaged + r.damaged,
      missing: acc.missing + r.missing,
      totalUnits: acc.totalUnits + r.totalUnits,
      validated: acc.validated + r.validated,
      rejected: acc.rejected + r.rejected,
      waiting: acc.waiting + r.waiting,
    }),
    {
      damaged: 0,
      missing: 0,
      totalUnits: 0,
      validated: 0,
      rejected: 0,
      waiting: 0,
    },
  )

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-elev/20">
      <div className="px-4 py-3">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      </div>
      {rows.length === 0 ? (
        <div className="px-4 pb-6 pt-2 text-center">
          <p className="text-xs font-semibold text-foreground">
            No reports in this range
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Adjust the date range to see report totals.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[500px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-y border-line text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2">{firstHeader}</th>
                <th className="px-2.5 py-2">Damaged</th>
                <th className="px-2.5 py-2">Missing</th>
                <th className="px-2.5 py-2">Total units</th>
                <th className="px-2.5 py-2">Validated</th>
                <th className="px-2.5 py-2">Rejected</th>
                <th className="px-4 py-2">Waiting</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.name}>
                  <th
                    scope="row"
                    className="px-4 py-2.5 font-semibold text-foreground"
                  >
                    {r.name}
                  </th>
                  <td className="px-2.5 py-2.5 tabular-nums">{r.damaged}</td>
                  <td className="px-2.5 py-2.5 tabular-nums">{r.missing}</td>
                  <td className="px-2.5 py-2.5 tabular-nums">{r.totalUnits}</td>
                  <td className="px-2.5 py-2.5 tabular-nums">{r.validated}</td>
                  <td className="px-2.5 py-2.5 tabular-nums">{r.rejected}</td>
                  <td className="px-4 py-2.5 tabular-nums">{r.waiting}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line font-semibold text-foreground">
                <th scope="row" className="px-4 py-2.5">
                  Total
                </th>
                <td className="px-2.5 py-2.5 tabular-nums">{totals.damaged}</td>
                <td className="px-2.5 py-2.5 tabular-nums">{totals.missing}</td>
                <td className="px-2.5 py-2.5 tabular-nums">
                  {totals.totalUnits}
                </td>
                <td className="px-2.5 py-2.5 tabular-nums">
                  {totals.validated}
                </td>
                <td className="px-2.5 py-2.5 tabular-nums">
                  {totals.rejected}
                </td>
                <td className="px-4 py-2.5 tabular-nums">{totals.waiting}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  )
}

function ReportDrawerBody({
  actor,
  report,
  order,
  status,
  state,
  notify,
  readOnly = false,
  rejectOpen,
  onRejectOpenChange,
  onClose,
  onOpenReplenishment,
}: {
  actor: OpsActor
  report: FieldIncidentReport
  order: WarehouseOrderRequest | undefined
  status: DamageDisplayStatus
  state: ReturnType<typeof useOperationsStore>
  notify: (text: string) => void
  readOnly?: boolean
  rejectOpen: boolean
  onRejectOpenChange: (open: boolean) => void
  onClose: () => void
  onOpenReplenishment?: () => void
}) {
  const [rejectReason, setRejectReason] = useState("")
  const [rejectNote, setRejectNote] = useState("")
  const [photoPreview, setPhotoPreview] = useState<{ reportId: string; index: number } | null>(null)
  const [copiedSig, setCopiedSig] = useState(false)
  const [followUpOpen, setFollowUpOpen] = useState(false)

  const [reconDecision, setReconDecision] =
    useState<LegacyInventoryReconciliationDecision>("no-adjustment-required")
  const [reconQty, setReconQty] = useState(String(report.quantity || 1))
  const [reconReason, setReconReason] = useState("")

  const [allocBatchId, setAllocBatchId] = useState("")
  const [allocQty, setAllocQty] = useState("1")

  const invAsset = state.inventory.find(
    (i) =>
      (report.lineId && i.assetId === report.lineId) ||
      i.assetCode === report.itemCode ||
      i.name.toLowerCase() === report.itemName.toLowerCase(),
  )

  const linkedOrders = state.acquisitions.filter(
    (a) => a.reportId === report.id,
  )
  const onTheWay = linkedOrders
    .filter((a) => a.status !== "Received & Stocked")
    .reduce((s, a) => s + Math.max(0, a.quantity - (a.receivedQty ?? 0)), 0)
  const receivedQty = linkedOrders.reduce(
    (s, a) =>
      s +
      (a.receivedQty ??
        (a.status === "Received & Stocked" ? a.quantity : 0)),
    0,
  )
  const stillToOrder = Math.max(0, report.quantity - onTheWay - receivedQty)
  const hasRelatedReplenishment = Boolean(invAsset || linkedOrders.length > 0)

  const returnedAtIso = getReturnedTimestamp(report, order)
  const eventShortDate = order?.startDateTime
    ? formatManilaMonthDay(extractManilaDateKey(order.startDateTime))
    : ""
  const heldQuantity =
    status === "Waiting for validation" && returnedAtIso
      ? report.inventoryAdjustedQty ?? report.quantity
      : 0

  const photos = getCheckpointPhotos(report)

  const eligibleTrips = useMemo(() => {
    if (report.reportType !== "Damage" || !order) return []
    return (order.dispatchBatches ?? []).filter(
      (b) =>
        !b.deletedAt &&
        b.stage !== "Cancelled" &&
        b.items.some(
          (i) =>
            (report.lineId &&
              (i.assetId === report.lineId ||
                i.manifestLineId === report.lineId)) ||
            i.itemCode === report.itemCode ||
            i.name === report.itemName,
        ),
    )
  }, [order, report.itemCode, report.itemName, report.lineId, report.reportType])

  const existingAllocations = report.tripAllocations ?? []
  const allocatedQty =
    report.batchId && existingAllocations.length === 0
      ? report.quantity
      : existingAllocations.reduce((s, a) => s + a.quantity, 0)
  const remainingAllocQty = Math.max(0, report.quantity - allocatedQty)

  useEffect(() => {
    setRejectReason("")
    setRejectNote("")
    setFollowUpOpen(false)
    setCopiedSig(false)
    setAllocBatchId(eligibleTrips[0]?.id ?? "")
    setAllocQty(String(remainingAllocQty || 1))
  }, [eligibleTrips, remainingAllocQty, report.id])

  const isOtherRejectReason = rejectReason === "Other"
  const trimmedRejectNote = rejectNote.trim()
  const canSaveRejection =
    Boolean(rejectReason) && (!isOtherRejectReason || Boolean(trimmedRejectNote))

  const handleReject = async () => {
    if (!canSaveRejection) return
    const combinedNote = trimmedRejectNote
      ? `${rejectReason} — ${trimmedRejectNote}`
      : rejectReason
    const res = await resolveFieldIncidentReport(actor, report.id, {
      resolutionType: "Recovered",
      resolutionNotes: combinedNote,
    })
    notifyMutationResult(
      notify,
      res,
      res.ok && res.alreadyResolved
        ? `${report.itemName} was already resolved.`
        : "Report rejected and reason saved for the crew.",
    )
    if (res.ok) {
      onRejectOpenChange(false)
      onClose()
    }
  }

  const linkedTruckEntries = useMemo(() => {
    const raw =
      existingAllocations.length > 0
        ? existingAllocations.map((a) => ({
            batchId: a.batchId,
            quantity: a.quantity,
          }))
        : report.batchId
          ? [{ batchId: report.batchId, quantity: report.quantity }]
          : []
    return raw.map((entry) => {
      const batch = order?.dispatchBatches?.find((b) => b.id === entry.batchId)
      const baseLabel = batch
        ? `${batch.returnVehicleType ?? batch.vehicleType}${batch.plateNumber ? ` · ${batch.plateNumber}` : ""} (${batch.driverName || batch.id})`
        : entry.batchId
      const showQty = raw.length > 1 || entry.quantity < report.quantity
      return {
        batchId: entry.batchId,
        label: showQty ? `${baseLabel} × ${entry.quantity}` : baseLabel,
      }
    })
  }, [existingAllocations, order?.dispatchBatches, report.batchId, report.quantity])

  const stockAdjustmentText = (() => {
    if (typeof report.inventoryAdjustedQty !== "number") {
      return "Stock adjustment not recorded"
    }
    if (report.inventoryRecoveryApplied) {
      return "Adjustment reversed — returned to On hand (0 units adjusted)"
    }
    if (report.inventoryAdjustedQty > 0) {
      const adjUnitsLabel =
        report.inventoryAdjustedQty === 1 ? "unit" : "units"
      const bucketLabel =
        report.reportType === "Damage" ? "Damaged" : "Missing"
      return `Adjusted by ${report.inventoryAdjustedQty} ${adjUnitsLabel} (${bucketLabel})`
    }
    return "No inventory adjustment (0 units)"
  })()

  const validationGuidanceText =
    status === "Reported"
      ? "Validate becomes available after return arrival or the return checklist is recorded."
      : status === "Waiting for validation"
        ? "Ready for Warehouse Operations Manager to Validate or Reject."
        : status === "Validated"
          ? `Validated report. ${stillToOrder} still to order for replacement; ${onTheWay} on the way.`
          : "Rejected (marked as recovered)."

  const parsedRejection =
    status === "Rejected"
      ? parseSavedRejection(report.resolutionNotes)
      : null

  const hasLegacyReconciliation = Boolean(
    report.needsWarehouseInventoryReconciliation,
  )
  const hasTripAttribution =
    report.reportType === "Damage" &&
    eligibleTrips.length > 0 &&
    remainingAllocQty > 0
  const hasInventoryFollowUp = hasLegacyReconciliation || hasTripAttribution

  return (
    <div className="min-w-0 space-y-5 border-t border-line pt-4 text-xs">
      {/* 1. Status */}
      <div className="space-y-2">
        <div>
          <ReportStatusBadge status={status} />
        </div>
        {heldQuantity > 0 && (
          <p className="text-muted-foreground">
            {heldQuantity} {heldQuantity === 1 ? "unit is" : "units are"} set
            aside in stock until this is validated.
          </p>
        )}
      </div>

      {/* 2. Report Details (including Crew note & Return status) */}
      <section className="space-y-3 border-t border-line pt-4">
        <h3 className="text-xs font-semibold text-foreground">
          Report details
        </h3>
        <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-3.5">
          <div>
            <dt className="text-[11px] text-muted-foreground">Item</dt>
            <dd className="mt-0.5 break-words font-medium text-foreground">
              {report.itemName}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-muted-foreground">Quantity</dt>
            <dd className="mt-0.5 font-medium tabular-nums text-foreground">
              {report.quantity}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-muted-foreground">Type</dt>
            <dd className="mt-0.5 font-medium text-foreground">
              {displayReportType(report.reportType)}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-muted-foreground">Event</dt>
            <dd className="mt-0.5 break-words font-medium text-foreground">
              {report.eventTitle}
              {eventShortDate ? ` · ${eventShortDate}` : ""}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-muted-foreground">Source</dt>
            <dd className="mt-0.5 font-medium text-foreground">
              {displayReportSource(report)}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-muted-foreground">Reporter</dt>
            <dd className="mt-0.5 break-words font-medium text-foreground">
              {report.submittedByName}
            </dd>
          </div>
          <div className="col-span-2">
            <dt className="text-[11px] text-muted-foreground">Crew note</dt>
            <dd className="mt-0.5 break-words font-medium text-foreground">
              {report.description || "No note provided."}
            </dd>
          </div>
          {(linkedTruckEntries.length > 0 ||
            (report.reportType === "Damage" && eligibleTrips.length > 0)) && (
            <div className="col-span-2">
              <dt className="text-[11px] text-muted-foreground">
                {linkedTruckEntries.length > 1
                  ? "Linked trucks"
                  : "Linked truck"}
              </dt>
              <dd className="mt-0.5 break-words font-medium text-foreground">
                {linkedTruckEntries.length > 0 ? (
                  linkedTruckEntries.map((entry, idx) => (
                    <div key={`${entry.batchId}-${idx}`}>{entry.label}</div>
                  ))
                ) : (
                  <span className="text-muted-foreground">Not linked</span>
                )}
              </dd>
            </div>
          )}
          <div className="col-span-2">
            <dt className="text-[11px] text-muted-foreground">Return status</dt>
            <dd className="mt-0.5 break-words font-medium text-foreground">
              {returnedAtIso
                ? `Marked returned by the crew on ${fmtStamp(returnedAtIso)} PHT`
                : "Not marked returned yet"}
            </dd>
          </div>
        </dl>
      </section>

      {/* 3. Evidence Photos */}
      <section className="space-y-2.5 border-t border-line pt-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-foreground">Photos</h3>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {photos.length} attached
          </span>
        </div>
        {report.reportType === "Damage" && photos.length === 0 && (
          <p className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
            Damaged reports require at least one photo.
          </p>
        )}
        {photos.length > 0 ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {photos.map((src, idx) => (
              <figure
                key={`${src}-${idx}`}
                className="overflow-hidden rounded-xl border border-line bg-elev/25"
              >
                <button
                  type="button"
                  aria-label={`View evidence photo ${idx + 1} for ${report.itemName}`}
                  onClick={() => setPhotoPreview({ reportId: report.id, index: idx })}
                  className="block w-full cursor-zoom-in transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <Visual
                    src={src}
                    label={`Crew evidence photo ${idx + 1} for ${report.itemName}`}
                    className="h-36 w-full object-cover"
                  />
                </button>
                <figcaption className="px-3 py-2 text-[11px] text-muted-foreground">
                  Photo {idx + 1}
                </figcaption>
              </figure>
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-xl border border-dashed border-line bg-elev/25 p-4 text-muted-foreground">
            <ImageOff size={16} />
            <span>No photos attached to this missing-item report.</span>
          </div>
        )}
      </section>

      {/* 4. Available Media Signature / Evidence Metadata */}
      {(() => {
        const integrity = report.mediaIntegrity
        const showIntegrity =
          integrity && !integrity.simulated ? integrity : undefined
        const hash = showIntegrity?.sha256
        return (
          <section className="min-w-0 space-y-2 rounded-xl border border-line bg-elev/20 p-3.5">
            <h3 className="text-xs font-semibold text-foreground">
              Media signature
            </h3>
            <div className="divide-y divide-line/60 text-[11px]">
              {hash && (
                <div className="flex items-center justify-between gap-2 py-1.5">
                  <span className="shrink-0 text-muted-foreground">SHA-256</span>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <code className="truncate font-mono text-[11px] text-foreground">
                      {hash.length > 22
                        ? `${hash.slice(0, 10)}…${hash.slice(-8)}`
                        : hash}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(hash)
                        setCopiedSig(true)
                        notify("SHA-256 copied.")
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-elev hover:text-foreground"
                    >
                      {copiedSig ? <Check size={11} /> : <Copy size={11} />}
                      {copiedSig ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              )}
              {showIntegrity?.capturedAt && (
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <span className="text-muted-foreground">Captured</span>
                  <span className="font-medium tabular-nums text-foreground">
                    {fmtStamp(showIntegrity.capturedAt)} PHT
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-3 py-1.5">
                <span className="text-muted-foreground">Submitted</span>
                <span className="font-medium tabular-nums text-foreground">
                  {fmtStamp(report.submittedAt)} PHT
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <span className="text-muted-foreground">Checkpoint</span>
                <span className="font-medium text-foreground">
                  {report.checkpoint}
                </span>
              </div>
              {showIntegrity?.signatureStatus && (
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <span className="text-muted-foreground">Signature</span>
                  <span
                    className={
                      showIntegrity.signatureStatus === "match"
                        ? "font-semibold text-emerald-500 dark:text-emerald-400"
                        : showIntegrity.signatureStatus === "mismatch"
                          ? "font-semibold text-rose-500 dark:text-rose-400"
                          : "text-muted-foreground"
                    }
                  >
                    {showIntegrity.signatureStatus === "match"
                      ? "Signature matches"
                      : showIntegrity.signatureStatus === "mismatch"
                        ? "Signature mismatch"
                        : "Signature unavailable"}
                  </span>
                </div>
              )}
            </div>
          </section>
        )
      })()}

      {/* 5. Stock Adjustment & Warehouse Validation */}
      <section className="divide-y divide-line/60 rounded-xl border border-line bg-elev/25">
        <div className="space-y-1 p-3.5">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            STOCK ADJUSTMENT
          </p>
          <p className="break-words text-foreground/95">
            {stockAdjustmentText}
          </p>
        </div>
        <div className="space-y-1.5 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              WAREHOUSE VALIDATION
            </p>
            <ReportStatusBadge status={status} />
          </div>
          <p className="break-words text-foreground/95">
            {validationGuidanceText}
          </p>
          {status === "Validated" &&
            hasRelatedReplenishment &&
            onOpenReplenishment && (
              <button
                type="button"
                onClick={onOpenReplenishment}
                className="inline-flex items-center gap-1 pt-0.5 text-xs font-medium text-primary hover:underline"
              >
                View in Replenishment
                <ChevronRight size={13} />
              </button>
            )}
        </div>
      </section>

      {/* 6. Saved Rejection Reason */}

      {parsedRejection && (
        <div className="space-y-1 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
          <p className="font-semibold text-amber-700 dark:text-amber-200">
            Reason sent to crew: {parsedRejection.reason}
          </p>
          {parsedRejection.note && (
            <p className="break-words text-foreground/85">
              {parsedRejection.note}
            </p>
          )}
        </div>
      )}

      {/* Secondary Inventory Follow-up Trigger (keeps drawer clean & within width) */}
      {!readOnly && hasInventoryFollowUp && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-elev/30 px-3.5 py-2.5">
          <div className="min-w-0 space-y-0.5">
            <p className="font-medium text-foreground">Inventory follow-up</p>
            <p className="text-[11px] text-muted-foreground">
              {hasLegacyReconciliation && hasTripAttribution
                ? "Inventory reconciliation & trip attribution available"
                : hasLegacyReconciliation
                  ? "Inventory Reconciliation Required"
                  : `${remainingAllocQty} of ${report.quantity} unallocated across dispatch trips`}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-8 shrink-0 px-3 text-xs"
            onClick={() => setFollowUpOpen(true)}
          >
            Open follow-up
          </Button>
        </div>
      )}

      {/* Secondary Modal: Legacy Reconciliation & Trip Damage Attribution */}
      <Modal
        open={followUpOpen}
        onClose={() => setFollowUpOpen(false)}
        title="Inventory follow-up"
        panelClassName="max-w-lg"
      >
        <div className="space-y-4 text-xs">
          {hasLegacyReconciliation && (
            <section className="space-y-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-4">
              <div className="flex items-center gap-2 font-semibold text-amber-700 dark:text-amber-200">
                <TriangleAlert size={14} />
                <span>Inventory Reconciliation Required</span>
              </div>
              <Field label="Decision">
                <SelectField
                  label="Decision"
                  value={reconDecision}
                  onChange={(v) =>
                    setReconDecision(v as LegacyInventoryReconciliationDecision)
                  }
                >
                  <option value="no-adjustment-required">
                    No adjustment required (counts belong to other events)
                  </option>
                  <option value="reverse-attributable-loss">
                    Reverse attributable loss on this item
                  </option>
                </SelectField>
              </Field>
              {reconDecision === "reverse-attributable-loss" && (
                <Field label="Attributable quantity">
                  <Input
                    type="number"
                    min={1}
                    max={report.quantity}
                    value={reconQty}
                    onChange={(e) => setReconQty(e.target.value)}
                  />
                </Field>
              )}
              <Field label="Documented reason">
                <Input
                  value={reconReason}
                  onChange={(e) => setReconReason(e.target.value)}
                  placeholder="Physical count or audit evidence…"
                />
              </Field>
              <Button
                type="button"
                onClick={async () => {
                  const res = await reconcileLegacyIncidentInventory(
                    actor,
                    report.id,
                    {
                      decision: reconDecision,
                      attributableQty:
                        reconDecision === "reverse-attributable-loss"
                          ? Number(reconQty)
                          : undefined,
                      reason: reconReason,
                    },
                  )
                  notifyMutationResult(
                    notify,
                    res,
                    `Completed inventory reconciliation for ${report.itemName}.`,
                  )
                  if (res.ok && !hasTripAttribution) {
                    setFollowUpOpen(false)
                  }
                }}
              >
                Confirm reconciliation
              </Button>
            </section>
          )}

          {hasTripAttribution && (
            <section className="@container space-y-3 rounded-xl border border-line bg-elev/30 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-foreground">
                  Trip damage attribution
                </span>
                <Badge tone="warning">
                  {remainingAllocQty} of {report.quantity} unallocated
                </Badge>
              </div>
              {order &&
                eligibleTrips.some((b) => {
                  const ti = b.items.find(
                    (i) =>
                      (report.lineId &&
                        (i.assetId === report.lineId ||
                          i.manifestLineId === report.lineId)) ||
                      i.itemCode === report.itemCode ||
                      i.name === report.itemName,
                  )
                  return ti
                    ? getTripItemDamageSummary(
                      state.incidentReports,
                      order,
                      b,
                      ti,
                    ).isExcessive
                    : false
                }) && (
                  <p className="text-rose-500 dark:text-rose-300">
                    Warning: trip damage allocation exceeds carried quantity on
                    one or more trips.
                  </p>
                )}
              <div className="grid grid-cols-1 items-end gap-2 @[280px]:grid-cols-[minmax(0,1fr)_84px] @[410px]:grid-cols-[minmax(0,1fr)_84px_auto]">
                <div className="min-w-0">
                  <Field label="Dispatch trip">
                    <SelectField
                      label="Dispatch trip"
                      value={allocBatchId}
                      onChange={setAllocBatchId}
                    >
                      {eligibleTrips.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.returnVehicleType ?? b.vehicleType}
                          {b.plateNumber ? ` · ${b.plateNumber}` : ""} (
                          {b.driverName || b.id})
                        </option>
                      ))}
                    </SelectField>
                  </Field>
                </div>
                <div className="min-w-0">
                  <Field label="Qty">
                    <Input
                      type="number"
                      min={1}
                      max={remainingAllocQty}
                      value={allocQty}
                      onChange={(e) => setAllocQty(e.target.value)}
                    />
                  </Field>
                </div>
                <div className="@[280px]:col-span-2 @[280px]:flex @[280px]:justify-end @[410px]:col-span-1">
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full @[280px]:w-auto"
                    onClick={async () => {
                      const res = await allocateIncidentToTrip(actor, report.id, {
                        batchId: allocBatchId,
                        quantity: Number(allocQty),
                      })
                      notifyMutationResult(
                        notify,
                        res,
                        `Allocated ×${allocQty} damage to dispatch trip.`,
                      )
                      if (res.ok && remainingAllocQty - Number(allocQty) <= 0 && !hasLegacyReconciliation) {
                        setFollowUpOpen(false)
                      }
                    }}
                  >
                    Allocate
                  </Button>
                </div>
              </div>
            </section>
          )}

          <div className="flex justify-end">
            <Button variant="ghost" onClick={() => setFollowUpOpen(false)}>
              Close
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reject Modal (maps to Recovered) */}
      <Modal
        open={rejectOpen}
        onClose={() => onRejectOpenChange(false)}
        title="Reject report"
      >
        <div className="space-y-4">
          <p className="text-xs text-muted-foreground">
            Choose the reason to send back to the onsite crew. This saves the
            reason with the report.
          </p>
          <Field label="Reason">
            <SelectField
              label="Reason"
              value={rejectReason}
              onChange={setRejectReason}
            >
              <option value="">Choose a reason</option>
              {REJECT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </SelectField>
          </Field>
          <Field label={isOtherRejectReason ? "Note (Required)" : "Note (Optional)"}>
            <textarea
              className={textareaCls}
              rows={3}
              maxLength={240}
              required={isOtherRejectReason}
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder={
                isOtherRejectReason
                  ? "Required note for crew and audit log…"
                  : "Optional note for crew and audit log…"
              }
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => onRejectOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={!canSaveRejection}
              onClick={handleReject}
            >
              Save rejection
            </Button>
          </div>
        </div>
      </Modal>

      {photoPreview?.reportId === report.id && photos[photoPreview.index] && (
        <FullscreenPhotoViewer
          photos={photos}
          index={photoPreview.index}
          label={`${report.itemName} · Crew evidence photo`}
          downloadPrefix="damage-missing-evidence"
          onIndexChange={(index) => setPhotoPreview({ reportId: report.id, index })}
          onClose={() => setPhotoPreview(null)}
        />
      )}
    </div>
  )
}



function ReturnConflict({ actor, order }: { actor: OpsActor; order: WarehouseOrderRequest }) {
  const notify = useNotify()
  const [reconcileReturnsOpen, setReconcileReturnsOpen] = useState(false)
  const [legacyReconDrafts, setLegacyReconDrafts] = useState<Record<string, { qty: string; reason: string }>>({})
  const uncertainReturnLines = order.stockLines.filter(line => line.loadedQty > 0 && line.legacyReturnUncertain)
  return (
    <div>
      <Button type="button" variant="outline" onClick={() => setReconcileReturnsOpen(true)}>
        Review conflicting returns · {order.eventTitle}
      </Button>
      {/* Return Count Reconciliation Modal */}
      <Modal
        open={reconcileReturnsOpen}
        onClose={() => setReconcileReturnsOpen(false)}
        title={`Conflicting return records — ${order.eventTitle}`}
        panelClassName="max-w-2xl"
      >
        <div className="space-y-3 text-xs">
          {uncertainReturnLines.length === 0 ? (
            <p className="text-muted-foreground">All outbound return counts are reconciled.</p>
          ) : (
            uncertainReturnLines.map((line) => {
              const lrDraft = legacyReconDrafts[line.assetId] ?? {
                qty: "",
                reason: "",
              }
              return (
                <div
                  key={line.assetId}
                  className="grid gap-2 rounded-xl border border-line bg-elev/20 p-3 sm:grid-cols-[minmax(0,1fr)_96px_minmax(0,1.4fr)_auto] items-end"
                >
                  <div>
                    <div className="font-medium text-foreground">{line.name}</div>
                    <div className="text-[11px] text-muted-foreground">
                      Outbound: {line.loadedQty} · Recorded returned: {line.returnedQty}
                    </div>
                  </div>
                  <Field label="Verified Qty">
                    <Input
                      type="number"
                      min={0}
                      max={line.loadedQty}
                      value={lrDraft.qty}
                      onChange={(e) =>
                        setLegacyReconDrafts({
                          ...legacyReconDrafts,
                          [line.assetId]: { ...lrDraft, qty: e.target.value },
                        })
                      }
                    />
                  </Field>
                  <Field label="Reconciliation Reason">
                    <Input
                      value={lrDraft.reason}
                      onChange={(e) =>
                        setLegacyReconDrafts({
                          ...legacyReconDrafts,
                          [line.assetId]: { ...lrDraft, reason: e.target.value },
                        })
                      }
                      placeholder="Document physical count verification…"
                    />
                  </Field>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!lrDraft.qty.trim() || !lrDraft.reason.trim()}
                    onClick={async () => {
                      const res = await reconcileLegacyReturnManually(actor, order.eventId, line.assetId, {
                        verifiedQty: Number(lrDraft.qty),
                        reason: lrDraft.reason,
                      })
                      notifyMutationResult(
                        notify,
                        res,
                        res.ok ? `Reconciled return count for ${line.name}.` : "",
                      )
                      if (res.ok && uncertainReturnLines.length <= 1) {
                        setReconcileReturnsOpen(false)
                      }
                    }}
                  >
                    Reconcile
                  </Button>
                </div>
              )
            })
          )}
          <div className="flex justify-end pt-1">
            <Button type="button" variant="ghost" onClick={() => setReconcileReturnsOpen(false)}>
              Close
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
