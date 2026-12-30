import { useEffect, useState } from "react"
import {
  ArrowLeft,
  CalendarClock,
  Clock3,
  Pencil,
  Plus,
  X,
} from "lucide-react"
import Modal from "../../../components/overlay/Modal"
import DatePicker from "../../../components/ui/DatePicker"
import TimePicker from "../../../components/ui/TimePicker"
import { Badge, Button, Card, Field, Input, PageHeader, cx } from "../../../components/ui/ui"
import {
  advanceDispatchBatchStage,
  cancelDispatchBatch,
  confirmPostEventPullOut,
  createDispatchBatch,
  getEventDispatchBatchBalances,
  getEventManifestLines,
  getOperationsPersistenceWarning,
  isBatchOutboundInTransit,
  isBatchReturnInTransit,
  isBatchReturnPhase,
  OPERATIONS_PERSISTENCE_WARNING_TEXT,
  reconcileLegacyReturnManually,
  retryPersistOperationsStore,
  scheduleWarehouseLoading,
  setOperationsNavigationContext,
  setWarehouseSelectedEventId,
  submitArrivalCheckpoint,
  updateDispatchBatchDetails,
  useOperationsStore,
  type OperationsNavigationContext,
  type OpsActor,
  type WarehouseSubView,
} from "../../../operations/store"
import type {
  DispatchBatchDirection,
  DispatchBatchRecord,
} from "../../../operations/types"
import { notifyMutationResult, useNotify } from "../warehouse-shared"

import { fmtDateTime, MANILA_TIME_ZONE } from "../../../auth/manilaTime"
import { shiftManilaDateKey } from "../../../operations/scheduling"
import {
  formatManilaLocalDateTime,
  parseManilaDateTimeMs,
} from "../../../operations/staffing-calculator"
import DispatchWorkspace, { DispatchDirectory, parseManilaDateTime, type DispatchSelection } from "./DispatchWorkspace"

const manilaCalendarParts = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA_TIME_ZONE,
  year: "numeric",
  month: "numeric",
  day: "numeric",
})

function manilaDayNumber(date: Date): number {
  let year = 0
  let month = 1
  let day = 1
  for (const part of manilaCalendarParts.formatToParts(date)) {
    if (part.type === "year") year = Number(part.value)
    else if (part.type === "month") month = Number(part.value)
    else if (part.type === "day") day = Number(part.value)
  }
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000)
}

function compareEventProximity(aStart?: string, bStart?: string, todayDay = manilaDayNumber(new Date())): number {
  const dateA = parseManilaDateTime(aStart)
  const dateB = parseManilaDateTime(bStart)
  if (!dateA && !dateB) return 0
  if (!dateA) return 1
  if (!dateB) return -1
  const deltaA = manilaDayNumber(dateA) - todayDay
  const deltaB = manilaDayNumber(dateB) - todayDay
  const distDiff = Math.abs(deltaA) - Math.abs(deltaB)
  if (distDiff !== 0) return distDiff
  if ((deltaA >= 0) !== (deltaB >= 0)) return deltaA >= 0 ? -1 : 1
  return dateA.getTime() - dateB.getTime()
}

function downloadManifestCsv(
  filenameBase: string,
  rows: { code: string; name: string; planned: number; actual: number; status: string }[],
) {
  const csvRows = [
    ["Code", "Item", "Planned", "Actual", "Status"],
    ...rows.map((r) => [r.code, r.name, String(r.planned), String(r.actual), r.status]),
  ]
  const csv = csvRows
    .map((row) => row.map((val) => `"${String(val ?? "").replace(/"/g, '""')}"`).join(","))
    .join("\r\n")
  const link = document.createElement("a")
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }))
  link.href = url
  link.download = `${filenameBase.replace(/[^a-z0-9-_]+/gi, "-").toLowerCase()}.csv`
  link.click()
  URL.revokeObjectURL(url)
}

function openManifestPrintWindow(title: string, subtitle: string, rows: { code: string; name: string; planned: number; actual: number; status: string }[]) {
  if (typeof window === "undefined") return
  const w = window.open("", "_blank", "width=900,height=700")
  if (!w) return
  w.opener = null
  const escapeHtml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  const bodyRows = rows
    .map(
      (r) =>
        `<tr><td>${escapeHtml(r.code)}</td><td>${escapeHtml(r.name)}</td><td style="text-align:right">${r.planned}</td><td style="text-align:right">${r.actual}</td><td>${escapeHtml(r.status)}</td></tr>`,
    )
    .join("")
  w.document.write(`<!doctype html><html><head><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;padding:24px;color:#111}h1{font-size:18px;margin:0 0 4px}p{font-size:12px;color:#555;margin:0 0 16px}table{width:100%;border-collapse:collapse;font-size:12px}th,td{border:1px solid #ddd;padding:8px;text-align:left}th{background:#f5f5f5}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(subtitle)}</p><table><thead><tr><th>Code</th><th>Item</th><th style="text-align:right">Planned</th><th style="text-align:right">Actual</th><th>Status</th></tr></thead><tbody>${bodyRows}</tbody></table></body></html>`)
  w.document.close()
  w.focus()
  w.print()
}

function formatManilaDateTimeShort(ms: number): string {
  return new Date(ms).toLocaleString("en-US", {
    timeZone: MANILA_TIME_ZONE,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

export default function DispatchReturnsModule({
  actor,
  initialEventId,
  navUpdatedAt,
  embedded = false,
  onNavigate,
}: {
  actor: OpsActor
  initialEventId?: string
  initialSubView?: WarehouseSubView
  navUpdatedAt?: number
  embedded?: boolean
  onNavigate: (
    route: string,
    ctx?: string | Partial<OperationsNavigationContext>,
  ) => void
  onOpenModule?: () => void
}) {
  const state = useOperationsStore()
  const notify = useNotify()
  void onNavigate

  const [selectedEventId, setSelectedEventId] = useState(initialEventId)

  useEffect(() => {
    setSelectedEventId(initialEventId)
    setWorkspaceBatchId(null)
    setCreateBatchDir(null)
    setReconcileReturnsOpen(false)
  }, [initialEventId, navUpdatedAt])

  // Return count reconciliation modal state
  const [reconcileReturnsOpen, setReconcileReturnsOpen] = useState(false)
  const [loadingSchedule, setLoadingSchedule] = useState<{ eventId: string; time: string } | null>(null)
  const [legacyReconDrafts, setLegacyReconDrafts] = useState<
    Record<string, { qty: string; reason: string }>
  >({})

  // Standalone Dispatch & Returns state (filters, modals)
  const [workspaceBatchId, setWorkspaceBatchId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState("")
  const [stageFilter, setStageFilter] = useState<string>("all")
  const [directionFilter, setDirectionFilter] = useState<string>("all")
  const [reconcileFilter, setReconcileFilter] = useState<string>("all")

  const [createBatchDir, setCreateBatchDir] = useState<DispatchBatchDirection | null>(null)
  const [batchVehicleType, setBatchVehicleType] = useState("")
  const [batchPlateNumber, setBatchPlateNumber] = useState("")
  const [batchDriverName, setBatchDriverName] = useState("")
  const [batchSelectedQtyByLine, setBatchSelectedQtyByLine] = useState<Record<string, number>>({})

  const [batchToDelete, setBatchToDelete] = useState<DispatchBatchRecord | null>(null)

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const eventEntries: DispatchSelection[] = []

  if (!embedded && !selectedEventId) {
    for (const candidate of state.orderRequests) {
      const lines = getEventManifestLines(state, candidate.eventId)
      const awaitingLoading =
        !candidate.warehouseClosed &&
        lines.length > 0 &&
        !lines.some((line) => line.loadingCounted)
      const hasLoadingShortfall = lines.some(
        (line) => line.loadingCounted && line.loadedQty < line.plannedQty,
      )
      const hasVerificationRequired = lines.some((line) => line.blockedByLegacyReview)
      const hasCloseoutShortfall = lines.some(
        (line) => line.loadedQty < line.plannedQty || line.blockedByLegacyReview,
      )
      const hasIncident = state.incidentReports.some(
        (report) => report.eventId === candidate.eventId && report.resolutionStatus !== "Resolved",
      )
      if (reconcileFilter === "reconciled") {
        if (hasCloseoutShortfall || hasIncident || !candidate.warehouseClosed) continue
      } else if (candidate.warehouseClosed) {
        continue
      }
      const needsAttention = hasLoadingShortfall || hasVerificationRequired
      if (reconcileFilter === "attention" && !needsAttention) continue

      const matchesEvent = (candidate.eventTitle + " " + candidate.id + " " + candidate.venue)
        .toLowerCase().includes(normalizedQuery)
      const matchingBatches = (candidate.dispatchBatches ?? []).filter((batch) => {
        if (batch.deletedAt) return false
        if (stageFilter !== "all") {
          const matchesStage =
            batch.stage === stageFilter ||
            (stageFilter === "Outbound in transit" && isBatchOutboundInTransit(batch)) ||
            (stageFilter === "Return in transit" && isBatchReturnInTransit(batch))
          if (!matchesStage) return false
        }
        if (directionFilter === "outbound" && isBatchReturnPhase(batch)) return false
        if (directionFilter === "return" && !isBatchReturnPhase(batch)) return false
        return matchesEvent || (
          batch.id + " " +
          batch.vehicleType + " " +
          batch.plateNumber + " " +
          batch.driverName + " " +
          (batch.returnVehicleType ?? "") + " " +
          (batch.returnPlateNumber ?? "") + " " +
          (batch.returnDriverName ?? "")
        ).toLowerCase().includes(normalizedQuery)
      })

      const isFilteringBatches = stageFilter !== "all" || directionFilter !== "all"
      if (!matchingBatches.length && (isFilteringBatches || !matchesEvent)) continue
      const planned = lines.reduce((total, line) => total + line.plannedQty, 0)
      const loaded = lines.reduce((total, line) => total + Math.min(line.loadedQty, line.plannedQty), 0)
      eventEntries.push({
        order: candidate,
        needsAttention,
        awaitingLoading,
        hasLoadingShortfall,
        hasVerificationRequired,
        loadingPercent: planned ? Math.round(loaded / planned * 100) : 0,
      })
    }
    const todayDay = manilaDayNumber(new Date())
    eventEntries.sort((a, b) => compareEventProximity(a.order.startDateTime, b.order.startDateTime, todayDay))
  }

  if (!embedded && !selectedEventId) {
    return (
      <div className="min-w-0 space-y-6">
        <PageHeader
          crumbs={["Dashboard", "Dispatch & Returns"]}
          title="Dispatch & Returns"
          subtitle="Dispatch manifests, vehicle assignments, and transit checkpoints."
        />
        <DispatchDirectory
          query={searchQuery}
          onQueryChange={setSearchQuery}
          filters={[
            {
              label: "Dispatch stage",
              value: stageFilter,
              onChange: setStageFilter,
              options: [
                ["all", "All stages"],
                ["Planned", "Planned"],
                ["Loaded", "Loaded"],
                ["Outbound in transit", "Outbound in transit"],
                ["Delivered", "Delivered"],
                ["Return loading", "Return loading"],
                ["Return in transit", "Return in transit"],
                ["Returned", "Returned"],
                ["Cancelled", "Cancelled"],
              ],
            },
            {
              label: "Direction",
              value: directionFilter,
              onChange: setDirectionFilter,
              options: [["all", "All directions"], ["outbound", "Outbound"], ["return", "Return"]],
            },
            {
              label: "Reconciliation",
              value: reconcileFilter,
              onChange: setReconcileFilter,
              options: [["all", "All reconciliation"], ["attention", "Needs attention"], ["reconciled", "Reconciled / closed"]],
            },
          ]}
          entries={eventEntries}
          onSelect={(entry) => {
            setSelectedEventId(entry.order.eventId)
            setWarehouseSelectedEventId(entry.order.eventId)
            setWorkspaceBatchId(entry.batch?.id ?? null)
          }}
        />
      </div>
    )
  }

  const leaveWorkspace = () => {
    setSelectedEventId(undefined)
    if (!embedded) {
      setWarehouseSelectedEventId("")
      setOperationsNavigationContext({ eventId: undefined, subView: undefined }, { merge: true })
    }
    setWorkspaceBatchId(null)
    setCreateBatchDir(null)
  }

  const order = state.orderRequests.find((candidate) => candidate.eventId === (embedded ? initialEventId : selectedEventId))
  if (!order) {
    return (
      <div className="space-y-4">
        <Card className="p-8 text-center text-muted-foreground">Event order record not found.</Card>
        {!embedded && <Button type="button" variant="outline" icon={ArrowLeft} onClick={leaveWorkspace}>Back to dispatch list</Button>}
      </div>
    )
  }

  const manifestLines = getEventManifestLines(state, order.eventId)
  const uncertainReturnLines = manifestLines.filter(
    (l) => l.loadedQty > 0 && l.legacyReturnUncertain,
  )

  const eventBatches = (order.dispatchBatches ?? []).filter((batch) => !batch.deletedAt)
  const selectedBatch = eventBatches.find((batch) => batch.id === workspaceBatchId)
  const eventBalances = getEventDispatchBatchBalances(state, order.eventId)

  const openCreateBatchModal = (dir: DispatchBatchDirection) => {
    setCreateBatchDir(dir)
    setBatchVehicleType("")
    setBatchPlateNumber("")
    setBatchDriverName("")
    setBatchSelectedQtyByLine({})
  }

  const exportManifest = (batch?: DispatchBatchRecord, format: "pdf" | "csv" = "pdf") => {
    const payload = batch
      ? (() => {
        const inReturn = isBatchReturnPhase(batch)
        const outboundSummary = `Outbound: ${batch.vehicleType} (${batch.plateNumber}) · Driver: ${batch.driverName}`
        const returnSummary = inReturn
          ? ` | Return: ${batch.returnVehicleType ?? batch.vehicleType} (${batch.returnPlateNumber ?? batch.plateNumber}) · Driver: ${batch.returnDriverName ?? batch.driverName}`
          : ""
        return {
          title: `${order.eventTitle} — Trip ${batch.id}`,
          subtitle: outboundSummary + returnSummary,
          filenameBase: `lumiere-manifest-${order.id}-trip-${batch.id}`,
          rows: batch.items.map((item) => ({
            code: item.itemCode,
            name: item.name,
            planned:
              inReturn && batch.direction === "outbound"
                ? (item.returnPlannedQty ?? item.actualQty ?? item.plannedQty)
                : item.plannedQty,
            actual:
              inReturn && batch.direction === "outbound"
                ? (item.returnActualQty ?? 0)
                : item.actualQty,
            status: batch.stage,
          })),
        }
      })()
      : {
        title: `${order.eventTitle} — Full Event Manifest`,
        subtitle: `${order.id} · ${order.venue || "Not configured"}`,
        filenameBase: `lumiere-manifest-${order.id}-full`,
        rows: manifestLines.map((line) => ({
          code: line.code,
          name: line.name,
          planned: line.plannedQty,
          actual: line.loadedQty,
          status: line.blockedByLegacyReview
            ? "Migration Hold"
            : line.loadedQty >= line.plannedQty
              ? "Loaded"
              : "Shortfall / Pending",
        })),
      }

    if (format === "csv") {
      downloadManifestCsv(payload.filenameBase, payload.rows)
      notify("Manifest CSV downloaded.")
      return
    }
    openManifestPrintWindow(payload.title, payload.subtitle, payload.rows)
  }

  const renderDispatchWorkspace = () => (
    <DispatchWorkspace
      key={order.eventId}
      order={order}
      batches={eventBatches}
      batch={selectedBatch}
      onSelectBatch={setWorkspaceBatchId}
      manifest={manifestLines}
      readOnly={embedded}
      onMarkLoaded={(batch, counts) => {
        const res = advanceDispatchBatchStage(actor, { eventId: batch.eventId, batchId: batch.id, nextStage: "Loaded", counts })
        notifyMutationResult(notify, res, "Batch " + batch.id + " marked as loaded.")
        return res
      }}
      onMarkInTransit={(batch) => {
        const res = advanceDispatchBatchStage(actor, { eventId: batch.eventId, batchId: batch.id, nextStage: "Outbound in transit" })
        notifyMutationResult(notify, res, "Trip " + batch.id + " marked as outbound in transit.")
      }}
      onMarkDelivered={(batch, evidence) => {
        const res = advanceDispatchBatchStage(actor, { eventId: batch.eventId, batchId: batch.id, nextStage: "Delivered", evidence })
        notifyMutationResult(notify, res, "Trip " + batch.id + " marked as delivered.")
      }}
      onRecordArrival={(batch, checkpoint, evidence) => {
        const res = submitArrivalCheckpoint(actor, {
          eventId: batch.eventId,
          batchId: batch.id,
          checkpoint,
          photoUrl: evidence.photoUrl,
          photoUrls: [evidence.photoUrl],
          notes: evidence.notes,
        })
        notifyMutationResult(notify, res, `${checkpoint} recorded for ${batch.id}.`)
        return res
      }}
      onRetryPersistArrival={(batch, checkpoint) => {
        const res = retryPersistOperationsStore()
        if (!res.ok) {
          notify(res.error, "error")
          return { status: "pending", error: res.error }
        }
        notify(`${checkpoint} recorded for ${batch.id}.`, "success")
        return { status: "saved" }
      }}
      onStartReturn={(batch, evidence) => {
        const res = confirmPostEventPullOut(actor, batch.eventId, {
          batchId: batch.id,
          photoUrl: evidence.photoUrls[0],
          photoUrls: evidence.photoUrls,
          notes: evidence.notes,
        })
        notifyMutationResult(notify, res, "Return loading started for trip " + batch.id + ".")
        return res
      }}
      onRetryPersistPullOut={(batch) => {
        const res = retryPersistOperationsStore()
        if (!res.ok) {
          notify(res.error, "error")
          return { status: "pending", error: res.error }
        }
        notify(`Return loading started for trip ${batch.id}.`, "success")
        return { status: "saved" }
      }}
      onMarkReturnInTransit={(batch) => {
        const res = advanceDispatchBatchStage(actor, { eventId: batch.eventId, batchId: batch.id, nextStage: "Return in transit" })
        notifyMutationResult(notify, res, "Trip " + batch.id + " marked as return in transit.")
      }}
      onMarkReturned={(batch) => {
        const res = advanceDispatchBatchStage(actor, { eventId: batch.eventId, batchId: batch.id, nextStage: "Returned" })
        notifyMutationResult(notify, res, "Trip " + batch.id + " marked as returned.")
      }}
      onUpdateBatch={(batch, patch) => {
        const res = updateDispatchBatchDetails(actor, {
          eventId: order.eventId,
          batchId: batch.id,
          vehicleType: patch.vehicleType,
          plateNumber: patch.plateNumber,
          driverName: patch.driverName,
          handoffNotes: patch.handoffNotes,
        }) as { ok: true; savedToStorage?: boolean; persistenceWarning?: string } | { ok: false; error: string }
        notifyMutationResult(notify, res, res.ok ? `Batch ${batch.id} updated.` : "")
        if (!res.ok) return { status: "error", error: res.error }
        if (res.savedToStorage === false || getOperationsPersistenceWarning()) {
          return {
            status: "pending",
            error: res.persistenceWarning || getOperationsPersistenceWarning() || OPERATIONS_PERSISTENCE_WARNING_TEXT,
          }
        }
        return { status: "saved" }
      }}
      onRetryPersistBatch={(batch) => {
        const res = retryPersistOperationsStore()
        if (!res.ok) {
          notify(res.error)
          return { status: "pending", error: res.error }
        }
        notify(`Batch ${batch.id} updated.`)
        return { status: "saved" }
      }}
      onDeleteBatch={setBatchToDelete}
      onExportPdf={() => exportManifest(selectedBatch, "pdf")}
      onExportCsv={() => exportManifest(selectedBatch, "csv")}
    />
  )

  return (
    <div className="min-w-0 space-y-6">
      {!embedded ? (
        <>
          <div className="dispatch-event-header">
            <PageHeader
              crumbs={["Dashboard", "Dispatch & Returns", order.eventTitle]}
              title={order.eventTitle}
              subtitle="Manage dispatch batches, cargo, and returns for this event."
              beforeHeading={
                <button type="button" className="mb-2 inline-flex items-center gap-2 rounded text-[13px] font-normal text-muted-foreground transition-colors hover:text-foreground" onClick={leaveWorkspace}>
                  <ArrowLeft size={15} strokeWidth={1.5} aria-hidden="true" />
                  Back to dispatch list
                </button>
              }
              actions={!order.warehouseClosed && (
                <>
                  {actor.role === "Warehouse Operations Manager" &&
                    uncertainReturnLines.length > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setReconcileReturnsOpen(true)}
                      >
                        Reconcile Return Counts ({uncertainReturnLines.length})
                      </Button>
                    )}
                  {(actor.role === "Warehouse Operations Manager" || actor.role === "System Admin") && (
                    order.scheduledWarehouseLoadingAt ? (
                      <button
                        type="button"
                        onClick={() => setLoadingSchedule({
                          eventId: order.eventId,
                          time: formatManilaLocalDateTime(Date.parse(order.scheduledWarehouseLoadingAt!)),
                        })}
                        className="inline-flex h-10 items-center gap-2 rounded-full border border-line bg-elev/70 px-3.5 text-xs transition-colors hover:border-foreground/30 hover:bg-elev focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        <Clock3 size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="text-muted-foreground">Loading</span>
                        <span className="text-muted-foreground" aria-hidden="true">·</span>
                        <span className="font-semibold text-foreground">
                          {formatManilaDateTimeShort(Date.parse(order.scheduledWarehouseLoadingAt))} PHT
                        </span>
                        <Pencil size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      </button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        icon={CalendarClock}
                        onClick={() => setLoadingSchedule({
                          eventId: order.eventId,
                          time: "",
                        })}
                      >
                        Schedule loading
                      </Button>
                    )
                  )}
                  <Button type="button" variant="solid" icon={Plus} onClick={() => openCreateBatchModal("outbound")}>New Outbound</Button>
                </>
              )}
            />
          </div>

          {renderDispatchWorkspace()}
        </>
      ) : (
        <div className="space-y-6">
          {renderDispatchWorkspace()}
        </div>
      )}

      <Modal
        open={loadingSchedule?.eventId === order.eventId}
        onClose={() => setLoadingSchedule(null)}
        title="Warehouse loading time"
        compact
        hideHeader
      >
        {loadingSchedule && (() => {
          const [datePart = "", timePart = ""] = loadingSchedule.time.split("T")
          const eventStartMs =
            parseManilaDateTimeMs(order.startDateTime) ??
            (Number.isFinite(Date.parse(order.startDateTime))
              ? Date.parse(order.startDateTime)
              : null)
          const eventStartLocal =
            eventStartMs !== null ? formatManilaLocalDateTime(eventStartMs) : ""
          const [eventStartDatePart = "", eventStartTimePart = ""] =
            eventStartLocal.split("T")
          const updateLoadingParts = (nextDate: string, nextTime: string) => {
            let clampedTime = nextTime
            if (
              eventStartDatePart &&
              nextDate &&
              nextDate === eventStartDatePart &&
              eventStartTimePart &&
              clampedTime &&
              clampedTime > eventStartTimePart
            ) {
              clampedTime = eventStartTimePart
            }
            const combined = nextDate || clampedTime ? `${nextDate}T${clampedTime}` : ""
            setLoadingSchedule({ ...loadingSchedule, time: combined })
          }
          const todayManila = formatManilaLocalDateTime(Date.now()).slice(0, 10)
          const tomorrowManila = shiftManilaDateKey(todayManila, 1)
          const todayDisabled = Boolean(eventStartDatePart && todayManila > eventStartDatePart)
          const tomorrowEightAmLocal = `${tomorrowManila}T08:00`
          const tomorrowEightAmMs = parseManilaDateTimeMs(tomorrowEightAmLocal)
          const tomorrowEightAmDisabled = Boolean(
            eventStartMs !== null &&
              tomorrowEightAmMs !== null &&
              tomorrowEightAmMs > eventStartMs,
          )
          const twoHoursBeforeLocal =
            eventStartMs !== null
              ? formatManilaLocalDateTime(eventStartMs - 2 * 60 * 60 * 1000)
              : ""
          const previewMs = parseManilaDateTimeMs(loadingSchedule.time)
          const afterEventStart = Boolean(
            previewMs !== null && eventStartMs !== null && previewMs > eventStartMs,
          )
          const canSaveLoadingTime = previewMs !== null && !afterEventStart
          const shortcutClass =
            "inline-flex h-7 items-center rounded-full border border-line bg-elev/70 px-3 text-xs font-medium text-foreground/90 transition-colors hover:border-foreground/30 hover:bg-elev hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40"

          return (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault()
                if (!canSaveLoadingTime) {
                  notify(
                    afterEventStart
                      ? "Choose a loading time at or before the event start."
                      : "Enter a valid warehouse loading date and time.",
                  )
                  return
                }
                const result = scheduleWarehouseLoading(actor, order.eventId, loadingSchedule.time)
                notifyMutationResult(notify, result, "Warehouse loading time saved.")
                if (result.ok && !getOperationsPersistenceWarning()) setLoadingSchedule(null)
              }}
            >
              <div className="-mx-5 flex items-start justify-between gap-3 border-b border-line px-5 pb-4">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-line bg-elev text-muted-foreground">
                    <CalendarClock size={22} aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-foreground">
                      Warehouse loading time
                    </h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Schedule when ground crew begins loading at the warehouse.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setLoadingSchedule(null)}
                  aria-label="Close"
                  className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-elev hover:text-foreground"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-foreground">
                    Loading starts
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-line bg-elev/70 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    <Clock3 size={12} aria-hidden="true" />
                    <span>PHT · UTC+8</span>
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  <div className="min-w-[160px] flex-1">
                    <DatePicker
                      editable
                      aria-label="Loading starts date (Manila time)"
                      value={datePart}
                      max={eventStartDatePart || undefined}
                      onChange={(d) => updateLoadingParts(d, timePart)}
                      className="border-line bg-card dark:border-[#383838]! dark:bg-[#202020]!"
                    />
                  </div>
                  <div className="w-full sm:w-[132px] sm:shrink-0">
                    <TimePicker
                      editable
                      aria-label="Loading starts time (Manila time)"
                      value={timePart}
                      max={
                        datePart && eventStartDatePart && datePart === eventStartDatePart
                          ? eventStartTimePart || undefined
                          : undefined
                      }
                      onChange={(t) => updateLoadingParts(datePart, t)}
                      className="border-line bg-card dark:border-[#383838]! dark:bg-[#202020]!"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    className={shortcutClass}
                    disabled={todayDisabled}
                    onClick={() => updateLoadingParts(todayManila, timePart)}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    className={shortcutClass}
                    disabled={tomorrowEightAmDisabled}
                    onClick={() =>
                      setLoadingSchedule({
                        ...loadingSchedule,
                        time: tomorrowEightAmLocal,
                      })
                    }
                  >
                    Tomorrow, 8:00 AM
                  </button>
                  {twoHoursBeforeLocal && (
                    <button
                      type="button"
                      className={shortcutClass}
                      onClick={() =>
                        setLoadingSchedule({
                          ...loadingSchedule,
                          time: twoHoursBeforeLocal,
                        })
                      }
                    >
                      2h before start
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 rounded-lg border border-line bg-elev/40 px-3 py-2 text-xs text-muted-foreground">
                <span
                  aria-hidden="true"
                  className={cx(
                    "size-1.5 shrink-0 rounded-full",
                    afterEventStart
                      ? "bg-rose-400"
                      : previewMs !== null
                        ? "bg-emerald-400"
                        : "bg-muted-foreground/50",
                  )}
                />
                <span>
                  {afterEventStart
                    ? "Choose a loading time at or before the event start."
                    : previewMs !== null
                      ? `${formatManilaDateTimeShort(previewMs)} (Manila time)`
                      : "Select a date and time to preview the dispatch schedule."}
                </span>
              </div>

              <div className="-mx-5 flex justify-end gap-2 border-t border-line px-5 pt-4">
                <Button type="button" variant="outline" onClick={() => setLoadingSchedule(null)}>Cancel</Button>
                <Button type="submit" disabled={!canSaveLoadingTime}>Save loading time</Button>
              </div>
            </form>
          )
        })()}
      </Modal>

      {/* MODALS (Create Batch + Delete Batch) */}
      <Modal
        open={Boolean(createBatchDir)}
        onClose={() => setCreateBatchDir(null)}
        title={
          createBatchDir === "return"
            ? `New Return (Ingress) Batch — ${order.eventTitle}`
            : `New Outbound (Egress) Batch — ${order.eventTitle}`
        }
        panelClassName="max-w-2xl"
      >
        {createBatchDir && (() => {
          const isOutbound = createBatchDir === "outbound"
          const selectedEntries = Object.entries(batchSelectedQtyByLine)
            .filter(([, q]) => q > 0)
            .map(([manifestLineId, qty]) => ({ manifestLineId, qty }))
          const allSelectedValid =
            selectedEntries.length > 0 &&
            selectedEntries.every(({ manifestLineId, qty }) => {
              const bal = eventBalances.find((b) => b.line.lineId === manifestLineId)
              if (!bal) return false
              const max = isOutbound ? bal.outboundRemainingQty : bal.returnRemainingQty
              return qty > 0 && qty <= max
            })
          const canSubmit =
            Boolean(batchVehicleType.trim()) &&
            Boolean(batchPlateNumber.trim()) &&
            Boolean(batchDriverName.trim()) &&
            allSelectedValid

          return (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Vehicle Type">
                  <Input
                    value={batchVehicleType}
                    onChange={(e) => setBatchVehicleType(e.target.value)}
                    placeholder="e.g. Box Truck (14ft)"
                  />
                </Field>
                <Field label="Plate Number">
                  <Input
                    value={batchPlateNumber}
                    onChange={(e) => setBatchPlateNumber(e.target.value)}
                    placeholder="e.g. NBC 1234"
                  />
                </Field>
                <Field label="Driver Name">
                  <Input
                    value={batchDriverName}
                    onChange={(e) => setBatchDriverName(e.target.value)}
                    placeholder="Assigned driver..."
                  />
                </Field>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold uppercase tracking-wider text-muted-foreground">
                    {isOutbound ? "Select Event Assets to Allocate" : "Select Outbound Assets to Return"}
                  </span>
                  <span className="text-muted-foreground">
                    {selectedEntries.length} asset(s) selected
                  </span>
                </div>

                {eventBalances.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-line p-4 text-center text-xs text-muted-foreground">
                    No approved manifest items released for this event yet.
                  </p>
                ) : (
                  <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                    {eventBalances.map((bal) => {
                      const remaining = isOutbound
                        ? bal.outboundRemainingQty
                        : bal.returnRemainingQty
                      const reserved = isOutbound
                        ? bal.outboundReservedQty
                        : bal.returnReservedQty
                      const eventTotal = isOutbound ? bal.line.plannedQty : bal.line.loadedQty
                      const checked = (batchSelectedQtyByLine[bal.line.lineId] ?? 0) > 0
                      const disabled = remaining <= 0

                      return (
                        <div
                          key={bal.line.lineId}
                          className={cx(
                            "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-3 text-xs",
                            disabled ? "bg-fg/[0.02] opacity-70" : "bg-card",
                          )}
                        >
                          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                            <input
                              type="checkbox"
                              disabled={disabled}
                              checked={checked}
                              onChange={(e) => {
                                setBatchSelectedQtyByLine((prev) => {
                                  if (!e.target.checked) {
                                    const next = { ...prev }
                                    delete next[bal.line.lineId]
                                    return next
                                  }
                                  return { ...prev, [bal.line.lineId]: remaining }
                                })
                              }}
                              className="mt-0.5"
                            />
                            <div className="min-w-0">
                              <div className="font-semibold text-foreground">{bal.line.name}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {isOutbound ? "Event Released" : "Actual Outbound"}: {eventTotal} ·{" "}
                                {isOutbound ? "Available" : "Returnable"}: {remaining}
                                {reserved > 0 ? ` · Reserved in open batch: ${reserved}` : ""}
                              </div>
                            </div>
                          </label>

                          {disabled ? (
                            <Badge tone="neutral">
                              {reserved > 0 ? "Reserved in Open Batch" : "None Available"}
                            </Badge>
                          ) : (
                            checked && (
                              <div className="flex items-center gap-1.5">
                                <span className="text-[11px] text-muted-foreground">Qty:</span>
                                <Input
                                  type="number"
                                  min={1}
                                  max={remaining}
                                  value={batchSelectedQtyByLine[bal.line.lineId] ?? 1}
                                  onChange={(e) => {
                                    const val = Math.max(
                                      1,
                                      Math.min(remaining, Math.floor(Number(e.target.value) || 1)),
                                    )
                                    setBatchSelectedQtyByLine((prev) => ({
                                      ...prev,
                                      [bal.line.lineId]: val,
                                    }))
                                  }}
                                  className="h-8 w-20 text-right"
                                />
                              </div>
                            )
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 border-t border-line pt-3">
                <Button type="button" variant="outline" onClick={() => setCreateBatchDir(null)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={!canSubmit}
                  onClick={() => {
                    const res = createDispatchBatch(actor, {
                      eventId: order.eventId,
                      direction: createBatchDir,
                      vehicleType: batchVehicleType,
                      plateNumber: batchPlateNumber,
                      driverName: batchDriverName,
                      items: selectedEntries,
                    })
                    notifyMutationResult(
                      notify,
                      res,
                      res.ok ? `Created ${createBatchDir} batch ${res.batch.id}.` : "",
                    )
                    if (res.ok) setCreateBatchDir(null)
                  }}
                >
                  Create Batch ({selectedEntries.length} Assets)
                </Button>
              </div>
            </div>
          )
        })()}
      </Modal>

      <Modal open={Boolean(batchToDelete)} onClose={() => setBatchToDelete(null)} title="Delete dispatch batch?" compact>
        {batchToDelete && (
          <>
            <p className="text-sm text-muted-foreground">
              Delete {batchToDelete.id} from dispatch and release its reserved quantities? The cancellation will be retained in the event record.
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setBatchToDelete(null)}>Keep batch</Button>
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  const res = cancelDispatchBatch(actor, {
                    eventId: batchToDelete.eventId,
                    batchId: batchToDelete.id,
                    deleteFromDispatch: true,
                  })
                  notifyMutationResult(notify, res, "Batch " + batchToDelete.id + " deleted.")
                  if (res.ok) {
                    setWorkspaceBatchId(null)
                    setBatchToDelete(null)
                  }
                }}
              >
                Delete batch
              </Button>
            </div>
          </>
        )}
      </Modal>

      {/* Return Count Reconciliation Modal */}
      <Modal
        open={reconcileReturnsOpen}
        onClose={() => setReconcileReturnsOpen(false)}
        title={`Reconcile Return Counts — ${order.eventTitle}`}
        panelClassName="max-w-2xl"
      >
        <div className="space-y-3 text-xs">
          {uncertainReturnLines.length === 0 ? (
            <p className="text-muted-foreground">All outbound return counts are reconciled.</p>
          ) : (
            uncertainReturnLines.map((line) => {
              const lrDraft = legacyReconDrafts[line.sourceId] ?? {
                qty: String(line.returnedQty),
                reason: "",
              }
              return (
                <div
                  key={line.lineId}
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
                          [line.sourceId]: { ...lrDraft, qty: e.target.value },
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
                          [line.sourceId]: { ...lrDraft, reason: e.target.value },
                        })
                      }
                      placeholder="Document physical count verification…"
                    />
                  </Field>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const res = reconcileLegacyReturnManually(actor, order.eventId, line.sourceId, {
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
