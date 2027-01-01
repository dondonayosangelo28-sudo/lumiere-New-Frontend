import { Component, Fragment, lazy, Suspense, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  MapPin,
  Pencil,
  Search,
  Trash2,
  Truck,
  UserRound,
  X,
} from "lucide-react"
import Modal from "../../../components/overlay/Modal"
import Dropdown from "../../../components/ui/Dropdown"
import ExportMenu from "../../../components/ui/ExportMenu"
import RowMenu from "../../../components/ui/RowMenu"
import { Badge, Button, Field, Input } from "../../../components/ui/ui"
import { compressImageToDataUrl } from "../../ground-crew/ground-crew-model"
import { getCheckpointPhotos, ReferencePhotoViewer } from "../../ground-crew/reference-photos"
import { fmtStamp } from "../../event-manager/shared"
import { MANILA_TIME_ZONE } from "../../../auth/manilaTime"
import { findSavedProjectVenueLocation } from "../../event-manager/preview-data"
import type {
  DispatchBatchDirection,
  DispatchBatchRecord,
  DispatchBatchStage,
  ManifestLineItem,
  WarehouseOrderRequest,
} from "../../../operations/types"
import { hasFernbrookSampleRoute } from "./fernbrook-sample-route"
import { isVenueLocation, type VenueLocation } from "../../../operations/venue-location"
import {
  getEventOutboundDepartureState,
  getPostEventPullOutReadiness,
  isBatchOutboundInTransit,
  isBatchReturnInTransit,
  isBatchReturnPhase,
} from "../../../operations/store-dispatch"
import "./dispatch-workspace.css"

export type DispatchSelection = {
  order: WarehouseOrderRequest
  batch?: DispatchBatchRecord
  needsAttention?: boolean
  awaitingLoading?: boolean
  hasLoadingShortfall?: boolean
  hasVerificationRequired?: boolean
  loadingPercent?: number
}

type Filter = { label: string; value: string; onChange: (value: string) => void; options: readonly (readonly [string, string])[] }

type DirectoryProps = {
  query: string
  onQueryChange: (query: string) => void
  filters: Filter[]
  entries: DispatchSelection[]
  onSelect: (entry: DispatchSelection) => void
}

export type BatchUpdateResult = { status: "saved" } | { status: "pending" | "error"; error: string }

type Props = {
  order: WarehouseOrderRequest
  batches: DispatchBatchRecord[]
  batch?: DispatchBatchRecord
  onSelectBatch: (id: string | null) => void
  manifest: ManifestLineItem[]
  onOpenEvent?: (tab: "overview" | "items" | "requests") => void
  onMarkLoaded: (
    batch: DispatchBatchRecord,
    counts?: Record<string, number>,
  ) =>
    | Promise<{ ok: boolean; error?: string; alreadyRecorded?: boolean } | void>
    | { ok: boolean; error?: string; alreadyRecorded?: boolean }
    | void
  onMarkInTransit: (batch: DispatchBatchRecord) => void | Promise<void>
  onMarkDelivered: (batch: DispatchBatchRecord, evidence?: { photoUrl?: string; notes?: string }) => void | Promise<void>
  onRecordArrival?: (
    batch: DispatchBatchRecord,
    checkpoint: "Venue Arrival" | "Warehouse Arrival",
    evidence: { photoUrl: string; notes: string },
  ) =>
    | Promise<{
        ok: boolean
        error?: string
        savedToStorage?: boolean
        persistenceWarning?: string
      } | void>
    | {
        ok: boolean
        error?: string
        savedToStorage?: boolean
        persistenceWarning?: string
      }
    | void
  onRetryPersistArrival?: (
    batch: DispatchBatchRecord,
    checkpoint: "Venue Arrival" | "Warehouse Arrival",
  ) =>
    | { status: "saved" | "pending" | "error"; error?: string }
    | Promise<{ status: "saved" | "pending" | "error"; error?: string }>
  onStartReturn: (
    batch: DispatchBatchRecord,
    evidence: { photoUrls: string[]; notes: string },
  ) =>
    | Promise<{
        ok: boolean
        error?: string
        alreadyRecorded?: boolean
        alreadyConfirmed?: boolean
        savedToStorage?: boolean
        persistenceWarning?: string
      } | void>
    | {
        ok: boolean
        error?: string
        alreadyRecorded?: boolean
        alreadyConfirmed?: boolean
        savedToStorage?: boolean
        persistenceWarning?: string
      }
    | void
  onRetryPersistPullOut?: (
    batch: DispatchBatchRecord,
  ) =>
    | { status: "saved" | "pending" | "error"; error?: string }
    | Promise<{ status: "saved" | "pending" | "error"; error?: string }>
  onMarkReturnInTransit: (batch: DispatchBatchRecord) => void | Promise<void>
  onMarkReturned: (batch: DispatchBatchRecord) => void | Promise<void>
  onUpdateBatch: (
    batch: DispatchBatchRecord,
    patch: { vehicleType: string; plateNumber: string; driverName: string; handoffNotes?: string },
  ) => BatchUpdateResult | Promise<BatchUpdateResult>
  onRetryPersistBatch: (batch: DispatchBatchRecord) => BatchUpdateResult | Promise<BatchUpdateResult>
  onDeleteBatch: (batch: DispatchBatchRecord) => void
  onExportPdf: () => void
  onExportCsv: () => void
  readOnly?: boolean
}

const outboundStages: DispatchBatchStage[] = [
  "Planned",
  "Loaded",
  "Outbound in transit",
  "Delivered",
  "Return loading",
  "Return in transit",
  "Returned",
]
const returnStages: DispatchBatchStage[] = ["Planned", "Loaded", "Return in transit", "Returned"]

function StageBadge({ order, batch }: DispatchSelection) {
  if (batch) {
    const tone =
      batch.stage === "Cancelled"
        ? "danger"
        : batch.stage === "Delivered" || batch.stage === "Returned"
          ? "success"
          : batch.stage === "Planned" ||
            batch.stage === "Loaded" ||
            batch.stage === "Return loading" ||
            batch.stage === "Outbound in transit" ||
            batch.stage === "Return in transit" ||
            batch.stage === "In Transit"
            ? "warning"
            : "neutral"
    const stageAttr =
      batch.stage === "In Transit"
        ? batch.direction === "return"
          ? "Return in transit"
          : "Outbound in transit"
        : batch.stage
    return (
      <span className="dispatch-stage-badge" data-stage={stageAttr}>
        <Badge tone={tone}>{batch.stage}</Badge>
      </span>
    )
  }
  if (order.warehouseClosed) return <Badge tone="success">Closed</Badge>
  if (order.warehouseArrival) return <Badge tone="warning">Return review</Badge>
  if (order.venueArrival) return <Badge tone="success">At venue</Badge>
  const departure = getEventOutboundDepartureState(order)
  if (departure.hasActiveOutboundBatches && departure.departedCount > 0) {
    return (
      <span className="dispatch-stage-badge" data-stage="Outbound in transit">
        <Badge tone={departure.allDeparted ? "info" : "warning"}>
          {departure.progressLabel}
        </Badge>
      </span>
    )
  }
  if (departure.allDeparted) {
    return (
      <span className="dispatch-stage-badge" data-stage="Outbound in transit">
        <Badge tone="info">In transit</Badge>
      </span>
    )
  }
  return <Badge tone="neutral">Preparing</Badge>
}

const DispatchRouteMap = lazy(() => import("./DispatchRouteMap"))

class RouteMapBoundary extends Component<{ children: ReactNode }, { unavailable: boolean }> {
  state = { unavailable: false }

  static getDerivedStateFromError() {
    return { unavailable: true }
  }

  render() {
    return this.state.unavailable
      ? <p className="dispatch-route-message">Interactive map unavailable on this device.</p>
      : this.props.children
  }
}

function getReturnPrerequisite(order: WarehouseOrderRequest, batch: DispatchBatchRecord) {
  if (!batch.warehouseArrival || (!batch.warehouseArrival.photoUrl && !order.warehouseArrival?.photoUrl)) {
    return "Record Warehouse Arrival"
  }
  if (batch.items.some((item) => !item.returnCounted)) {
    return "Save return counts"
  }
  return null
}

function getCheckpoints({ order, batch }: DispatchSelection) {
  const stages = batch?.direction === "return" ? returnStages : outboundStages
  const normalizedStage: DispatchBatchStage | undefined =
    batch?.stage === "In Transit"
      ? batch.direction === "return"
        ? "Return in transit"
        : "Outbound in transit"
      : batch?.stage
  const current = normalizedStage ? stages.indexOf(normalizedStage) : -1
  const departureState = batch ? undefined : getEventOutboundDepartureState(order)
  const checkpoints = batch
    ? stages.map((name, index) => ({
      name,
      done:
        index === 0 ||
        index <= current ||
        (name === "Outbound in transit" && Boolean(batch.departedAt)) ||
        (name === "Return in transit" && Boolean(batch.returnDepartedAt)),
      time:
        name === "Planned"
          ? batch.createdAt
          : name === "Loaded"
            ? batch.loadedAt
            : name === "Outbound in transit"
              ? batch.departedAt
              : name === "Delivered"
                ? (batch.deliveredAt ?? batch.venueArrival?.submittedAt)
                : name === "Return loading"
                  ? (batch.returnStartedAt ?? batch.postEventPullOut?.confirmedAt)
                  : name === "Return in transit"
                    ? (batch.returnDepartedAt ?? batch.warehouseArrival?.submittedAt ?? (batch.direction === "return" ? batch.departedAt : undefined))
                    : name === "Returned"
                      ? batch.returnedAt
                      : undefined,
      recordedBy:
        name === "Planned"
          ? batch.createdByName
          : name === "Loaded"
            ? batch.loadedByName
            : name === "Outbound in transit"
              ? batch.departedByName
              : name === "Delivered"
                ? (batch.deliveredByName ?? batch.venueArrival?.submittedByName)
                : name === "Return loading"
                  ? (batch.returnStartedByName ?? batch.postEventPullOut?.confirmedByName)
                  : name === "Return in transit"
                    ? (batch.returnDepartedByName ?? batch.warehouseArrival?.submittedByName)
                    : undefined,
    }))
    : [
      { name: "Loading checklist", done: Boolean(order.loadingChecklist), time: order.loadingChecklist?.submittedAt, recordedBy: order.loadingChecklist?.submittedByName },
      { name: "Warehouse departure", done: Boolean(departureState?.allDeparted), time: departureState?.departedAt, recordedBy: order.outboundDeparture?.confirmedByName },
      { name: "Venue arrival", done: Boolean(order.venueArrival), time: order.venueArrival?.submittedAt, recordedBy: order.venueArrival?.submittedByName },
      { name: "Warehouse return", done: Boolean(order.warehouseArrival), time: order.warehouseArrival?.submittedAt, recordedBy: order.warehouseArrival?.submittedByName },
      { name: "Accountability closeout", done: order.warehouseClosed, time: order.closedAt, recordedBy: order.closedByName },
    ]
  const next = batch?.stage === "Cancelled" ? -1 : checkpoints.findIndex((point) => !point.done)
  return checkpoints.map((point, index) => ({
    ...point,
    status: point.done ? "done" : index === next ? "next" : "pending",
    nextAction: batch && point.name === "Returned"
      ? getReturnPrerequisite(order, batch) ?? "Mark as returned"
      : undefined,
  }))
}

type Checkpoint = ReturnType<typeof getCheckpoints>[number]

function RecordedCheckpoints({ checkpoints }: { checkpoints: Checkpoint[] }) {

  return (
    <ol className="dispatch-track" aria-label="Recorded checkpoints">
      {checkpoints.map((point) => {
        const recordedBy = point.recordedBy?.trim().replace(/^(?:Demo )?Warehouse Operations Manager$/i, "")
        const displayLabel =
          point.status === "next" && point.name === "Loaded"
            ? "Next: Load truck"
            : point.status === "next" && point.name === "Return in transit"
              ? "Next: Mark as return in transit"
              : point.status === "next" && point.nextAction
                ? `Next: ${point.nextAction}`
                : point.name
        return (
          <li key={point.name} aria-current={point.status === "next" ? "step" : undefined} data-point={point.status}>
            <span className="dispatch-track-dot" aria-hidden="true">{point.done && <Check size={10} />}</span>
            <span>
              {displayLabel}
              {recordedBy ? ` · ${recordedBy}` : ""}
              <span className="sr-only">, {point.done ? "recorded" : "pending"}</span>
            </span>
            {point.time && <time dateTime={point.time}>{fmtStamp(point.time)}</time>}
          </li>
        )
      })}
    </ol>
  )
}

function resolveOrderVenuePin(order: WarehouseOrderRequest): VenueLocation | undefined {
  if (isVenueLocation(order.venueLocation)) return order.venueLocation
  return findSavedProjectVenueLocation({
    projectId: order.projectId,
    eventId: order.eventId,
  })
}

function RouteMapCard({ direction, order }: { direction: DispatchBatchDirection; order: WarehouseOrderRequest }) {
  const pin = resolveOrderVenuePin(order)
  const hasSampleRoute = !pin && hasFernbrookSampleRoute(order.venue)
  const label = pin
    ? "Pinned venue map for " + order.venue
    : hasSampleRoute ? "Sample " + direction + " route map between PUP Sta. Mesa and The Glasshouse at Fernbrook" : "Route map"

  return (
    <section id="dispatch-route-map" className="dispatch-panel dispatch-route-map" aria-label={label}>
      <div className="dispatch-route-frame">
        {pin || hasSampleRoute ? (
          <RouteMapBoundary>
            <Suspense fallback={<p className="dispatch-route-message" role="status">Loading map…</p>}>
              <DispatchRouteMap eventKey={order.eventId} direction={direction} venuePin={pin ? { ...pin, label: order.venue } : undefined} />
            </Suspense>
          </RouteMapBoundary>
        ) : <p className="dispatch-route-message">No venue pin has been saved for this event.</p>}
      </div>
    </section>
  )
}

type CargoRow = {
  id: string
  code: string
  name: string
  kind: string
  expected: number
  missingQty?: number
  actual: number
  returned?: number | null
  note?: string
  onHold?: boolean
}

function CheckpointPhotoCard({ src, name, typeLabel, disabled, onReplace, replaceLabel = "Replace", onRemove }: {
  src: string
  name: string
  typeLabel: string
  disabled: boolean
  onReplace?: () => void
  replaceLabel?: string
  onRemove: () => void
}) {
  return (
    <div className="rounded-xl border border-line bg-elev/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <img src={src} alt="" className="size-12 shrink-0 rounded-lg border border-line object-cover" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-foreground" title={name}>{name}</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">{typeLabel} · Ready to upload</div>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {onReplace && (
            <Button type="button" variant="outline" disabled={disabled} onClick={onReplace} className="h-8 px-3 text-xs">
              {replaceLabel}
            </Button>
          )}
          <Button type="button" variant="outline" disabled={disabled} aria-label={`Remove ${name}`} onClick={onRemove} className="h-8 px-2.5">
            <Trash2 size={14} aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  )
}

function CargoBalance({ checkpoints, rows, actualLabel, returnCounted }: { checkpoints: Checkpoint[]; rows: CargoRow[]; actualLabel: string; returnCounted?: string }) {
  const planned = rows.reduce((sum, row) => sum + row.expected, 0)
  const actual = rows.reduce((sum, row) => sum + row.actual, 0)
  return (
    <section id="dispatch-cargo" className="dispatch-panel dispatch-cargo-balance" aria-label="Cargo load">
      <header className="dispatch-visual-heading dispatch-cargo-heading">
        <div className="dispatch-visual-icon"><Boxes size={17} aria-hidden="true" /></div>
        <div><h2>Cargo load</h2><p>{rows.length} {rows.length === 1 ? "line item" : "line items"}</p></div>
      </header>
      <RecordedCheckpoints checkpoints={checkpoints} />
      <div className="dispatch-cargo-scores" data-fulfilled={planned > 0 && rows.every((row) => row.actual >= row.expected && !row.onHold)}>
        <div className="dispatch-cargo-copy">
          <div><strong>{actual.toLocaleString()}</strong><span> / {planned.toLocaleString()} {planned === 1 ? "unit" : "units"}</span><p>{actualLabel}</p></div>
          {returnCounted && <div className="dispatch-return-count"><strong>{returnCounted}</strong><p>Return lines counted</p></div>}
        </div>
        {planned > 0 && <progress className="dispatch-progress" aria-label={`${actualLabel} quantity`} value={Math.min(actual, planned)} max={planned} />}
      </div>
    </section>
  )
}

function DispatchVehicleImage() {
  return <img className="dispatch-vehicle-image" src="/dispatch-vehicle-cutout.png" alt="" width={1130} height={631} decoding="async" />
}

function formatCompactTripAddress(venue?: string, venueLocation?: VenueLocation): string {
  const rawVenue = venue?.trim() || ""
  const fallbackAddr = venueLocation?.address?.trim() || ""
  const fallbackName = venueLocation?.name?.trim() || ""
  if (!rawVenue && !fallbackAddr && !fallbackName) return "Venue pending"

  const dashMatch = rawVenue.match(/^(.+?)\s+[—–]\s+(.+)$/)
  const left = dashMatch ? dashMatch[1].trim() : fallbackName
  const right = dashMatch ? dashMatch[2].trim() : (fallbackAddr || rawVenue)

  const leftParts = left.split(",").map((s) => s.trim()).filter(Boolean)
  const rightParts = right.split(",").map((s) => s.trim()).filter(Boolean)

  const isNoise = (part: string) =>
    /^(philippines|ph)$/i.test(part) ||
    /^\d{4,6}$/.test(part) ||
    /^(metro manila|ncr|national capital region)$/i.test(part) ||
    /\b(district|province|region)\b$/i.test(part) ||
    /\b(block|blk|lot|zone|phase|purok)\b/i.test(part)

  const filteredRight = rightParts.filter((p) => !isNoise(p))
  const primary = leftParts[0] || filteredRight[0] || rawVenue
  const city =
    filteredRight.length > 0
      ? filteredRight[filteredRight.length - 1]
      : leftParts.length > 1
        ? leftParts[leftParts.length - 1]
        : ""

  const out: string[] = []
  const seen = new Set<string>()
  for (const part of [primary, city]) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out.join(", ") || rawVenue || "Venue pending"
}

function formatDetailedTripAddress(venue?: string, venueLocation?: VenueLocation): string {
  const rawVenue = venue?.trim() || ""
  const fallbackAddr = venueLocation?.address?.trim() || ""
  const fallbackName = venueLocation?.name?.trim() || ""
  if (!rawVenue && !fallbackAddr && !fallbackName) return "Venue pending"

  const dashMatch = rawVenue.match(/^(.+?)\s+[—–]\s+(.+)$/)
  const right = dashMatch ? dashMatch[2].trim() : (fallbackAddr || rawVenue)

  const rightParts = right.split(",").map((s) => s.trim()).filter(Boolean)

  const isMacroNoise = (part: string) =>
    /^(philippines|ph)$/i.test(part) ||
    /^\d{4,6}$/.test(part) ||
    /^(metro manila|ncr|national capital region)$/i.test(part) ||
    /\b(district|province|region)\b$/i.test(part)

  const venueParts = (dashMatch?.[1] || rawVenue || fallbackName)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
  const seen = new Set<string>()
  const addressParts = [venueParts[0], ...rightParts, ...venueParts.slice(1)].filter((part) => {
    if (!part || isMacroNoise(part)) return false
    const key = part.toLowerCase().replace(/ city$/, "")
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return addressParts.join(", ") || rawVenue || fallbackAddr || fallbackName
}

function RosterCard({ entry, selected, showChevron = true, onClick }: { entry: DispatchSelection; selected?: boolean; showChevron?: boolean; onClick: () => void }) {
  const { order, batch } = entry
  const activeBatches = (order.dispatchBatches ?? []).filter((item) => item.stage !== "Cancelled")
  const inReturn = batch ? isBatchReturnPhase(batch) : false
  const plate = batch ? (inReturn ? (batch.returnPlateNumber ?? batch.plateNumber) : batch.plateNumber) : undefined
  const driver = batch ? (inReturn ? (batch.returnDriverName ?? batch.driverName) : batch.driverName) : undefined
  const vehicle = batch ? (inReturn ? (batch.returnVehicleType ?? batch.vehicleType) : batch.vehicleType) : undefined
  const batchMeta = [plate, driver].filter((value): value is string => Boolean(value))
  if (batch?.direction === "outbound" && inReturn) {
    const returnedCount = batch.items.reduce((sum, item) => sum + (item.returnActualQty ?? 0), 0)
    const plannedReturnCount = batch.items.reduce(
      (sum, item) => sum + (item.returnPlannedQty ?? item.actualQty ?? item.plannedQty),
      0,
    )
    batchMeta.push(`${returnedCount}/${plannedReturnCount} returned`)
  }
  const secondary = batch ? "" : fmtStamp(order.startDateTime)
  const venue = formatCompactTripAddress(order.venue, order.venueLocation)
  return (
    <button type="button" className="dispatch-roster-card" aria-pressed={selected} onClick={onClick}>
      <span className="dispatch-roster-preview">
        <span className="dispatch-roster-copy">
          <span className="dispatch-roster-top">
            <span className="dispatch-id">{batch?.id ?? order.id}</span>
            {!batch && <StageBadge {...entry} />}
          </span>
          <span className="dispatch-roster-title">
            <span className="dispatch-roster-icon" data-kind={batch ? "batch" : "event"}>{batch ? <Truck size={18} aria-hidden="true" /> : <CalendarDays size={17} aria-hidden="true" />}</span>
            <strong>{batch ? vehicle || "Vehicle pending" : order.eventTitle}</strong>
          </span>
        </span>
        <DispatchVehicleImage />
        {showChevron && <ChevronRight className="dispatch-roster-chevron" size={15} aria-hidden="true" />}
      </span>
      <span className="dispatch-roster-venue" title={order.venue || "Venue pending"}>
        <MapPin size={13} aria-hidden="true" />
        <span className="dispatch-roster-venue-text">{venue}</span>
      </span>
      <span className="dispatch-roster-foot" data-kind={batch ? "batch" : "event"}>
        {batch ? (
          <>
            {batchMeta.map((item, index) => (
              <Fragment key={index}>
                <span className="dispatch-roster-meta">{item}</span>
                <span className="dispatch-roster-sep" aria-hidden="true">·</span>
              </Fragment>
            ))}
            <StageBadge {...entry} />
          </>
        ) : (
          <>
            <span>{secondary}</span>
            <span>{activeBatches.length} {activeBatches.length === 1 ? "batch" : "batches"}{entry.needsAttention && <span className="dispatch-attention"> · Review</span>}</span>
          </>
        )}
      </span>
    </button>
  )
}

function OperationDetails({ entry, readOnly = false, onMarkLoaded, onMarkInTransit, onMarkDelivered, onRecordWarehouseArrival, onStartReturn, onMarkReturnInTransit, onMarkReturned, onEditBatch, onDeleteBatch }: Pick<Props, "onMarkLoaded" | "onMarkInTransit" | "onMarkDelivered" | "onMarkReturnInTransit" | "onMarkReturned" | "onDeleteBatch" | "readOnly"> & { entry: DispatchSelection; onEditBatch: (batch: DispatchBatchRecord) => void; onRecordWarehouseArrival?: (batch: DispatchBatchRecord) => void; onStartReturn: (batch: DispatchBatchRecord) => void }) {
  const { batch, order } = entry
  const inReturnPhase = batch ? isBatchReturnPhase(batch) : false
  const fromWarehouse = !inReturnPhase
  const venue = formatDetailedTripAddress(order.venue, resolveOrderVenuePin(order))
  const scheduledAt = batch ? (inReturnPhase ? (batch.returnStartedAt ?? batch.createdAt) : batch.createdAt) : order.startDateTime
  const departureState = getEventOutboundDepartureState(order)
  const returnPrerequisite = batch ? getReturnPrerequisite(order, batch) : null
  const pullOutReadiness = batch ? getPostEventPullOutReadiness(order, undefined, batch.id) : null
  const batchLocked = Boolean(
    order.warehouseClosed ||
    batch?.departedAt ||
    (batch && batch.stage !== "Planned" && batch.stage !== "Loaded"),
  )
  const displayVehicle = batch ? (inReturnPhase ? (batch.returnVehicleType ?? batch.vehicleType) : batch.vehicleType) : undefined
  const displayPlate = batch ? (inReturnPhase ? (batch.returnPlateNumber ?? batch.plateNumber) : batch.plateNumber) : undefined
  const displayDriver = batch ? (inReturnPhase ? (batch.returnDriverName ?? batch.driverName) : batch.driverName) : undefined
  const checkpoints = batch ? [] : getCheckpoints({ order })
  const currentCheckpoint = checkpoints.find((point) => point.status === "next") ?? checkpoints[checkpoints.length - 1]
  return (
    <section id="dispatch-operation" className="dispatch-panel dispatch-operation">
      <header className="dispatch-section-heading">
        <div><h2>{batch ? "Operation details" : "Event details"}</h2>{batch && <p>{order.eventTitle}</p>}</div>
        {batch && !readOnly && (
          <RowMenu label="Batch actions" items={[
            ...(batch.stage === "Planned"
              ? [{
                label: "Mark as loaded",
                icon: Check,
                disabled: batchLocked ? "Available before departure." : undefined,
                onClick: () => onMarkLoaded(batch),
              }]
              : []),
            ...(batch.stage === "Loaded"
              ? [{
                label: batch.direction === "return" ? "Mark as return in transit" : "Mark as outbound in transit",
                icon: Truck,
                disabled: order.warehouseClosed ? "Event accountability is closed." : undefined,
                onClick: () => (batch.direction === "return" ? onMarkReturnInTransit(batch) : onMarkInTransit(batch)),
              }]
              : []),
            ...(isBatchOutboundInTransit(batch)
              ? [{
                label: "Mark as delivered",
                icon: Check,
                disabled: order.warehouseClosed
                  ? "Event accountability is closed."
                  : !departureState.allDeparted
                    ? "All active outbound trucks must depart before confirming Venue Arrival."
                    : undefined,
                onClick: () => onMarkDelivered(batch),
              }]
              : []),
            ...(batch.direction === "outbound" && batch.stage === "Delivered"
              ? [{
                label: "Start return",
                icon: Truck,
                disabled: order.warehouseClosed
                  ? "Event accountability is closed."
                  : pullOutReadiness && !pullOutReadiness.canConfirmPullOut
                    ? (pullOutReadiness.blockReason ?? "Available after scheduled event end time.")
                    : undefined,
                onClick: () => onStartReturn(batch),
              }]
              : []),
            ...(batch.stage === "Return loading"
              ? [{
                label: "Mark as return in transit",
                icon: Truck,
                disabled: order.warehouseClosed ? "Event accountability is closed." : undefined,
                onClick: () => onMarkReturnInTransit(batch),
              }]
              : []),
            ...(!batch.warehouseArrival &&
              isBatchReturnInTransit(batch) &&
              onRecordWarehouseArrival
              ? [{
                label: "Record Warehouse Arrival",
                icon: Check,
                disabled: order.warehouseClosed ? "Event accountability is closed." : undefined,
                onClick: () => onRecordWarehouseArrival(batch),
              }]
              : []),
            ...(isBatchReturnInTransit(batch) && batch.warehouseArrival && !returnPrerequisite
              ? [{
                label: "Mark as returned",
                icon: Check,
                disabled: order.warehouseClosed ? "Event accountability is closed." : undefined,
                onClick: () => onMarkReturned(batch),
              }]
              : []),
            {
              label: inReturnPhase ? "Edit return details" : "Edit details",
              icon: Pencil,
              disabled: order.warehouseClosed
                ? "Event accountability is closed."
                : batch.stage === "Cancelled"
                  ? "Cancelled batches are read-only."
                  : undefined,
              onClick: () => onEditBatch(batch),
            },
            {
              label: "Delete batch",
              icon: Trash2,
              danger: true,
              disabled: batchLocked || (batch.stage !== "Planned" && batch.stage !== "Loaded" && batch.stage !== "Cancelled") ? "Available before departure." : undefined,
              onClick: () => onDeleteBatch(batch),
            },
          ]} />
        )}
      </header>
      <div className="dispatch-operation-body">
        <dl className="dispatch-operation-grid" data-mode={batch ? "batch" : "event"}>
          <div className="dispatch-operation-driver">
            <dt>{batch ? (inReturnPhase ? "Return driver" : "Driver name") : "Event name"}</dt>
            <dd>{batch ? (displayDriver || "Driver pending") : order.eventTitle}</dd>
          </div>
          <div className="dispatch-operation-vehicle">
            <dt className="sr-only">{batch ? "Vehicle" : "Order and checkpoint"}</dt>
            <dd>
              <span className="dispatch-id">{batch?.id ?? order.id}</span>
              {batch ? (
                <span className="dispatch-operation-vehicle-name">
                  <Truck size={14} aria-hidden="true" />
                  {displayVehicle || "Vehicle pending"}
                  {displayPlate && <small>{displayPlate}</small>}
                </span>
              ) : currentCheckpoint && (
                <span className="dispatch-operation-vehicle-name" data-point={currentCheckpoint.status}>
                  <Truck size={14} aria-hidden="true" />
                  {currentCheckpoint.name}
                </span>
              )}
            </dd>
          </div>
          <div className="dispatch-operation-route">
            <dt className="sr-only">{batch ? "Route" : "Venue"}</dt>
            <dd>
              <ol className="dispatch-operation-stops">
                <li><span className="sr-only">From </span>{fromWarehouse ? "Warehouse" : venue}</li>
                <li><MapPin size={13} aria-hidden="true" /><span className="sr-only">To </span>{fromWarehouse ? venue : "Warehouse"}</li>
              </ol>
            </dd>
          </div>
          <div className="dispatch-operation-date">
            <dt>{batch ? (inReturnPhase ? "Return trip" : "Dispatch batch") : "Event schedule"}</dt>
            <dd>
              <CalendarDays size={14} aria-hidden="true" />
              {batch ? (
                <time dateTime={scheduledAt}>{fmtStamp(scheduledAt)}</time>
              ) : (
                <time dateTime={order.startDateTime}>
                  {formatEventScheduleRange(order.startDateTime, order.endDateTime)}
                </time>
              )}
            </dd>
          </div>
          {batch && !readOnly && (
            <div className="dispatch-operation-status">
              <dt className="sr-only">Status</dt>
              <dd><StageBadge {...entry} /></dd>
            </div>
          )}
        </dl>
        <DispatchVehicleImage />
      </div>
    </section>
  )
}

function CargoManifest({ rows, actualLabel, eventManifest, onExportPdf, onExportCsv }: {
  rows: CargoRow[]
  actualLabel: string
  eventManifest: boolean
  onExportPdf: () => void
  onExportCsv: () => void
  readOnly?: boolean
}) {
  return (
    <section className="dispatch-panel dispatch-manifest">
      <header className="dispatch-section-heading">
        <div><h2>Cargo manifest</h2><p>{rows.length} {rows.length === 1 ? "item" : "items"} in this manifest</p></div>
        <ExportMenu
          label="Export Manifest"
          disabled={!rows.length}
          onExportPdf={onExportPdf}
          onExportCsv={onExportCsv}
        />
      </header>
      {rows.length ? (
        <div className="dispatch-table-wrap" tabIndex={0} role="region" aria-label="Cargo manifest items">
          <table>
            <thead><tr><th scope="col">Asset</th><th scope="col">Type</th><th scope="col">Planned</th><th scope="col">{actualLabel}</th>{eventManifest && <th scope="col">Returned</th>}</tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row"><span>{row.name}</span><small>{row.code}{row.onHold && " · Review hold"}{row.missingQty && row.missingQty > 0 ? ` · ${row.expected} ready to load · ${row.missingQty} missing` : ""}{row.note ? ` · ${row.note}` : ""}</small></th>
                  <td>{row.kind}</td><td>{row.expected}</td><td>{row.actual}</td>
                  {eventManifest && <td>{row.returned ?? "—"}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="dispatch-empty">No items have been added to this manifest yet.</p>}
    </section>
  )
}

export function parseManilaDateTime(value?: string): Date | null {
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

function formatEventScheduleRange(start?: string, end?: string): string {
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

function EventSummaryCard({ entry, onClick }: { entry: DispatchSelection; onClick: () => void }) {
  const {
    order,
    awaitingLoading,
    hasLoadingShortfall,
    hasVerificationRequired,
  } = entry
  const batches = (order.dispatchBatches ?? []).filter((batch) => batch.stage !== "Cancelled")
  const outbound = batches.filter((batch) => batch.direction === "outbound").length
  const departureState = getEventOutboundDepartureState(order)
  const checkpoints = getCheckpoints({ order })
  const completedMilestones = checkpoints.filter((point) => point.done).length
  const progressPercent = order.warehouseClosed
    ? 100
    : Math.min(80, completedMilestones * 20)
  const progressLabel = order.warehouseClosed
    ? "100% · Completed"
    : `${progressPercent}%`
  return (
    <button type="button" className="dispatch-panel dispatch-summary" onClick={onClick}>
      <span className="dispatch-summary-top">
        <span className="dispatch-id">{order.id}</span>
        <span className="dispatch-summary-badges">
          {awaitingLoading && (
            <Badge tone="neutral">Awaiting Loading</Badge>
          )}
          {hasLoadingShortfall && (
            <Badge tone="warning">
              <span className="inline-flex items-center gap-1">
                <AlertTriangle size={13.39} aria-hidden="true" />
                <span>Loading Shortfall</span>
              </span>
            </Badge>
          )}
          {hasVerificationRequired && (
            <Badge tone="danger">
              <span className="inline-flex items-center gap-1">
                <AlertTriangle size={13.39} aria-hidden="true" />
                <span>Verification Required</span>
              </span>
            </Badge>
          )}
          <Badge tone={order.warehouseClosed ? "success" : "neutral"}>{order.warehouseClosed ? "Completed" : "Active"}</Badge>
        </span>
      </span>
      <span className="dispatch-summary-body">
        <strong className="dispatch-summary-title">{order.eventTitle}</strong>
        <span className="dispatch-summary-venue">
          <MapPin size={13.39} aria-hidden="true" />
          <span>{order.venue || "Venue pending"}</span>
        </span>
      </span>
      <span className="dispatch-summary-footer">
        <span className="dispatch-summary-counts">
          <strong><Truck size={14.42} aria-hidden="true" /> {batches.length} {batches.length === 1 ? "batch" : "batches"}</strong>
          {departureState.hasActiveOutboundBatches ? (
            <span>{departureState.progressLabel}</span>
          ) : (
            <>
              <span>{outbound} outbound</span>
              <span>{batches.length - outbound} return</span>
            </>
          )}
        </span>
        <span className="dispatch-summary-progress">
          <progress
            className="dispatch-progress"
            aria-label="Dispatch and returns progress"
            value={progressPercent}
            max={100}
          />
          <strong>{progressLabel}</strong>
        </span>
      </span>
    </button>
  )
}

export function DispatchDirectory({ query, onQueryChange, filters, entries, onSelect }: DirectoryProps) {
  return (
    <section className="dispatch-workspace dispatch-directory" aria-label="Dispatch directory">
      <div className="dispatch-directory-filters">
        <label className="dispatch-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder="Search events, vehicles, batch IDs…" aria-label="Search dispatch events, vehicles, or batch IDs" />
        </label>
        {filters.map((filter) => (
          <div key={filter.label} className="dispatch-select-wrap">
            <Dropdown aria-label={filter.label} value={filter.value} onChange={(event) => filter.onChange(event.target.value)} className="dispatch-select">
              {filter.options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </Dropdown>
            <ChevronDown size={15} aria-hidden="true" className="dispatch-select-chevron" />
          </div>
        ))}
      </div>
      {entries.length ? (
        <ul className="dispatch-directory-list">
          {entries.map((entry) => (
            <li key={entry.order.eventId + ":" + (entry.batch?.id ?? "")}>
              {entry.batch
                ? <RosterCard entry={entry} onClick={() => onSelect(entry)} />
                : <EventSummaryCard entry={entry} onClick={() => onSelect(entry)} />}
            </li>
          ))}
        </ul>
      ) : (
        <p className="dispatch-panel dispatch-empty" role="status">
          No active events match your search or filters.
        </p>
      )}
    </section>
  )
}

type BatchStageFilter = "all" | "in-transit" | "delivered" | "returned"

const BATCH_STAGE_FILTERS: readonly { id: BatchStageFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "in-transit", label: "In Transit" },
  { id: "delivered", label: "Delivered" },
  { id: "returned", label: "Returned" },
]

function matchesBatchStageFilter(batch: DispatchBatchRecord, filter: BatchStageFilter): boolean {
  if (filter === "all") return true
  if (filter === "in-transit") {
    return isBatchOutboundInTransit(batch) || isBatchReturnInTransit(batch) || batch.stage === "In Transit"
  }
  if (filter === "delivered") return batch.stage === "Delivered"
  return batch.stage === "Returned"
}

export default function DispatchWorkspace({
  order, batches, batch, onSelectBatch, manifest, onMarkLoaded, onMarkInTransit, onMarkDelivered, onRecordArrival, onRetryPersistArrival, onStartReturn, onRetryPersistPullOut, onMarkReturnInTransit, onMarkReturned, onUpdateBatch, onRetryPersistBatch, onDeleteBatch, onExportPdf, onExportCsv, readOnly = false,
}: Props) {
  const [batchQuery, setBatchQuery] = useState("")
  const [batchStageFilter, setBatchStageFilter] = useState<BatchStageFilter>("all")
  const stageTabRefs = useRef<Partial<Record<BatchStageFilter, HTMLButtonElement | null>>>({})
  const [editingBatch, setEditingBatch] = useState<DispatchBatchRecord | null>(null)
  const [editVehicle, setEditVehicle] = useState("")
  const [editPlate, setEditPlate] = useState("")
  const [editDriver, setEditDriver] = useState("")
  const [editPendingSave, setEditPendingSave] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [deliveryPrompt, setDeliveryPrompt] = useState<{
    batch: DispatchBatchRecord
    checkpoint: "Venue Arrival" | "Warehouse Arrival"
  } | null>(null)
  const [deliveryPhotoUrl, setDeliveryPhotoUrl] = useState("")
  const [deliveryNotes, setDeliveryNotes] = useState("")
  const [deliveryError, setDeliveryError] = useState<string | null>(null)
  const [deliveryCompressing, setDeliveryCompressing] = useState(false)
  const [deliveryPendingSave, setDeliveryPendingSave] = useState(false)
  const [deliveryFileMeta, setDeliveryFileMeta] = useState<{
    name: string
    typeLabel: string
  } | null>(null)
  const deliveryFileInputRef = useRef<HTMLInputElement | null>(null)
  const [pullOutPromptBatch, setPullOutPromptBatch] = useState<DispatchBatchRecord | null>(null)
  const [pullOutPhotos, setPullOutPhotos] = useState<{ src: string; name: string; typeLabel: string }[]>([])
  const pullOutFileInputRef = useRef<HTMLInputElement>(null)
  const replacePullOutPhotos = useRef(false)
  const [pullOutNotes, setPullOutNotes] = useState("")
  const [pullOutError, setPullOutError] = useState<string | null>(null)
  const [pullOutCompressing, setPullOutCompressing] = useState(false)
  const [pullOutPendingSave, setPullOutPendingSave] = useState(false)
  const [loadingPromptBatch, setLoadingPromptBatch] = useState<DispatchBatchRecord | null>(null)
  const [loadingCounts, setLoadingCounts] = useState<Record<string, string>>({})
  const [loadingError, setLoadingError] = useState<string | null>(null)
  const [activeProofViewer, setActiveProofViewer] = useState<{
    batchId: string
    checkpointName: string
    photos: string[]
    index: number
  } | null>(null)

  const openLoadingModal = (target: DispatchBatchRecord) => {
    const initial: Record<string, string> = {}
    for (const item of target.items) {
      initial[item.manifestLineId] =
        target.loadedAt || item.actualQty > 0
          ? String(item.actualQty)
          : String(item.plannedQty)
    }
    setLoadingPromptBatch(target)
    setLoadingCounts(initial)
    setLoadingError(null)
  }

  const openEditModal = (target: DispatchBatchRecord) => {
    const inReturn = isBatchReturnPhase(target) && target.direction === "outbound"
    setEditingBatch(target)
    setEditVehicle(inReturn ? (target.returnVehicleType ?? target.vehicleType) : target.vehicleType)
    setEditPlate(inReturn ? (target.returnPlateNumber ?? target.plateNumber) : target.plateNumber)
    setEditDriver(inReturn ? (target.returnDriverName ?? target.driverName) : target.driverName)
    setEditPendingSave(false)
    setEditError(null)
  }

  const closeEditModal = () => {
    setEditingBatch(null)
    setEditPendingSave(false)
    setEditError(null)
  }

  const submitBatchEdit = async () => {
    if (!editingBatch) return
    const latestBatch = batches.find((item) => item.id === editingBatch.id) ?? editingBatch
    const inReturn = isBatchReturnPhase(latestBatch) && latestBatch.direction === "outbound"
    const currentVehicle = inReturn ? (latestBatch.returnVehicleType ?? latestBatch.vehicleType) : latestBatch.vehicleType
    const currentPlate = inReturn ? (latestBatch.returnPlateNumber ?? latestBatch.plateNumber) : latestBatch.plateNumber
    const currentDriver = inReturn ? (latestBatch.returnDriverName ?? latestBatch.driverName) : latestBatch.driverName
    const isUnchangedInMemory =
      editPendingSave &&
      currentVehicle === editVehicle.trim() &&
      currentPlate === editPlate.trim() &&
      currentDriver === (editDriver.trim() || "Unassigned")
    const outcome = isUnchangedInMemory
      ? await onRetryPersistBatch(latestBatch)
      : await onUpdateBatch(latestBatch, {
        vehicleType: editVehicle,
        plateNumber: editPlate,
        driverName: editDriver,
      })
    if (outcome.status === "saved") {
      closeEditModal()
      return
    }
    setEditPendingSave(outcome.status === "pending")
    setEditError(outcome.error)
  }
  const proofSectionGroup = useId()
  const normalizedBatchQuery = batchQuery.trim().toLowerCase()
  const filteredBatches = batches.filter((item) => {
    if (!matchesBatchStageFilter(item, batchStageFilter)) return false
    if (!normalizedBatchQuery) return true
    const searchable = [
      item.id,
      item.vehicleType,
      item.plateNumber,
      item.driverName,
      item.returnVehicleType,
      item.returnPlateNumber,
      item.returnDriverName,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
    return searchable.includes(normalizedBatchQuery)
  })
  const activeStageLabel = BATCH_STAGE_FILTERS.find((item) => item.id === batchStageFilter)?.label ?? "All"
  const handleStageTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = BATCH_STAGE_FILTERS.findIndex((item) => item.id === batchStageFilter)
    if (currentIndex < 0) return
    let nextIndex = currentIndex
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % BATCH_STAGE_FILTERS.length
    else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + BATCH_STAGE_FILTERS.length) % BATCH_STAGE_FILTERS.length
    else if (event.key === "Home") nextIndex = 0
    else if (event.key === "End") nextIndex = BATCH_STAGE_FILTERS.length - 1
    else return
    event.preventDefault()
    const nextFilter = BATCH_STAGE_FILTERS[nextIndex].id
    setBatchStageFilter(nextFilter)
    stageTabRefs.current[nextFilter]?.focus()
  }
  const entry = { order, batch }
  const checkpoints = getCheckpoints(entry)
  const hasRoute = isVenueLocation(order.venueLocation) || hasFernbrookSampleRoute(order.venue)
  const batchInReturn = batch ? isBatchReturnPhase(batch) : false
  const rows: CargoRow[] = batch
    ? batch.items.map((item) => {
      const expected = batchInReturn && batch.direction === "outbound"
        ? (item.returnPlannedQty ?? item.actualQty ?? item.plannedQty)
        : item.plannedQty
      const actual = batchInReturn && batch.direction === "outbound"
        ? (item.returnActualQty ?? 0)
        : item.actualQty
      const notes: string[] = []
      if (batchInReturn && !item.returnCounted && batch.direction === "outbound") notes.push("Uncounted")
      if (batchInReturn && (item.returnShortageQty ?? 0) > 0) notes.push(`${item.returnShortageQty} short`)
      if (batchInReturn && (item.returnDamagedQty ?? 0) > 0) notes.push(`${item.returnDamagedQty} damaged`)
      return {
        id: item.manifestLineId,
        name: item.name,
        code: item.itemCode,
        kind: item.kind,
        expected,
        actual,
        note: notes.length ? notes.join(" · ") : undefined,
      }
    })
    : [
      ...manifest.map((item) => ({
        id: item.lineId,
        name: item.name,
        code: item.code,
        kind: item.sourceType === "stock" ? "Stock" : "Custom",
        expected: item.plannedQty,
        missingQty: item.missingQty,
        actual: item.loadedQty,
        returned:
          item.returnCounted && !item.legacyReturnUncertain
            ? item.returnedQty
            : null,
        onHold: item.blockedByLegacyReview,
      })),
      ...order.stockLines
        .filter(
          (s) =>
            s.category !== "Custom Fabrication" &&
            s.deficitQty > 0 &&
            !manifest.some(
              (m) => m.sourceType === "stock" && m.sourceId === s.assetId,
            ),
        )
        .map((s) => ({
          id: `stk-deficit-${s.assetId}`,
          name: s.name,
          code: s.assetCode,
          kind: "Stock",
          expected: 0,
          missingQty: s.deficitQty,
          actual: s.loadedQty,
          returned: null,
        })),
    ]
  const actualLabel = batchInReturn ? "Returned" : "Loaded"
  const returnLines = batch ? [] : manifest.filter((line) => line.loadedQty > 0)
  const counted = returnLines.filter((line) => line.returnCounted && !line.legacyReturnUncertain).length

  return (
    <div className="dispatch-workspace dispatch-event-workspace">
      <aside className="dispatch-panel dispatch-roster" aria-label="This event’s dispatch batches">
        <label className="dispatch-search dispatch-roster-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={batchQuery}
            onChange={(event) => setBatchQuery(event.target.value)}
            placeholder="Search batches"
            aria-label="Search batches"
          />
        </label>
        <div
          className="dispatch-roster-filters"
          role="tablist"
          aria-label="Filter batches by stage"
          onKeyDown={handleStageTabKeyDown}
        >
          {BATCH_STAGE_FILTERS.map((item) => {
            const active = batchStageFilter === item.id
            return (
              <button
                key={item.id}
                ref={(el) => {
                  stageTabRefs.current[item.id] = el
                }}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                className="dispatch-roster-filter"
                onClick={() => setBatchStageFilter(item.id)}
              >
                {item.label}
              </button>
            )
          })}
        </div>
        <ul className="dispatch-roster-list">
          {filteredBatches.map((item) => (
            <li key={item.id}>
              <RosterCard
                entry={{ order, batch: item }}
                selected={item.id === batch?.id}
                showChevron={false}
                onClick={() => onSelectBatch(item.id === batch?.id ? null : item.id)}
              />
            </li>
          ))}
          {filteredBatches.length === 0 && (
            <li className="dispatch-roster-empty" role="status">
              {batches.length === 0
                ? "No dispatch batches yet."
                : normalizedBatchQuery && batchStageFilter !== "all"
                  ? `No ${activeStageLabel.toLowerCase()} batches match “${batchQuery.trim()}”.`
                  : normalizedBatchQuery
                    ? `No batches match “${batchQuery.trim()}”.`
                    : `No ${activeStageLabel.toLowerCase()} batches.`}
            </li>
          )}
        </ul>
        <a className="dispatch-jump" href={hasRoute ? "#dispatch-route-map" : "#dispatch-cargo"}>View selection <ArrowRight size={14} aria-hidden="true" /></a>
      </aside>
      <div className="dispatch-detail">
        <div className="dispatch-visuals">
          <RouteMapCard direction={batchInReturn ? "return" : "outbound"} order={order} />
          <CargoBalance checkpoints={checkpoints} rows={rows} actualLabel={actualLabel} returnCounted={returnLines.length ? String(counted) + " / " + String(returnLines.length) : undefined} />
        </div>
        <OperationDetails
          entry={entry}
          readOnly={readOnly}
          onMarkLoaded={openLoadingModal}
          onMarkInTransit={onMarkInTransit}
          onMarkDelivered={(targetBatch) => {
            if (targetBatch.venueArrival || order.venueArrival) {
              onMarkDelivered(targetBatch)
            } else {
              setDeliveryPrompt({ batch: targetBatch, checkpoint: "Venue Arrival" })
              setDeliveryPhotoUrl("")
              setDeliveryFileMeta(null)
              setDeliveryNotes("")
              setDeliveryError(null)
              setDeliveryPendingSave(false)
              setDeliveryCompressing(false)
            }
          }}
          onRecordWarehouseArrival={(targetBatch) => {
            setDeliveryPrompt({ batch: targetBatch, checkpoint: "Warehouse Arrival" })
            setDeliveryPhotoUrl("")
            setDeliveryFileMeta(null)
            setDeliveryNotes("")
            setDeliveryError(null)
            setDeliveryPendingSave(false)
            setDeliveryCompressing(false)
          }}
          onStartReturn={(targetBatch) => {
            setPullOutPromptBatch(targetBatch)
            setPullOutPhotos([])
            setPullOutNotes("")
            setPullOutError(null)
            setPullOutCompressing(false)
            setPullOutPendingSave(false)
          }}
          onMarkReturnInTransit={onMarkReturnInTransit}
          onMarkReturned={onMarkReturned}
          onEditBatch={openEditModal}
          onDeleteBatch={onDeleteBatch}
        />
        <CargoManifest rows={rows} actualLabel={actualLabel} eventManifest={!batch} onExportPdf={onExportPdf} onExportCsv={onExportCsv} />
        {batch && [
          { name: "Venue arrival", record: batch.venueArrival },
          { name: "Post-Event Pull-Out", record: batch.postEventPullOut },
          { name: "Warehouse arrival", record: batch.warehouseArrival },
        ].map(({ name, record }) => {
          if (!record) return null
          const photos = getCheckpointPhotos(record)
          const time = "submittedAt" in record ? record.submittedAt : record.confirmedAt
          const by = "submittedByName" in record ? record.submittedByName : record.confirmedByName
          return (
            <details
              name={proofSectionGroup}
              className="rounded-xl border border-edge bg-card p-4 text-sm"
              key={`${batch?.id ?? "event"}-${name}`}
            >
              <summary className="cursor-pointer font-semibold">
                {name} · {by}
              </summary>
              <p className="mt-2 text-xs text-muted-foreground">
                {new Date(time).toLocaleString("en-PH", { timeZone: "Asia/Manila" })}
                {record.location?.status === "captured" &&
                  ` · ${record.location.latitude.toFixed(5)}, ${record.location.longitude.toFixed(5)}`}
              </p>
              {photos.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {photos.map((src, i) => (
                    <button
                      type="button"
                      key={i}
                      onClick={() =>
                        setActiveProofViewer({
                          batchId: batch.id,
                          checkpointName: name,
                          photos,
                          index: i,
                        })
                      }
                      aria-label={`Open ${name} proof ${i + 1}`}
                      className="cursor-pointer overflow-hidden rounded-lg border border-edge/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <img
                        src={src}
                        alt={`${name} proof ${i + 1}`}
                        className="block size-24 rounded-lg object-cover"
                      />
                    </button>
                  ))}
                </div>
              )}
            </details>
          )
        })}
        {activeProofViewer && activeProofViewer.batchId === batch?.id && (
          <ReferencePhotoViewer
            photos={activeProofViewer.photos.map((src, i) => ({
              id: `${activeProofViewer.checkpointName}-${i}`,
              label: `${activeProofViewer.checkpointName} proof ${i + 1}`,
              src,
            }))}
            index={activeProofViewer.index}
            onIndexChange={(nextIndex) =>
              setActiveProofViewer((prev) =>
                prev ? { ...prev, index: nextIndex } : null,
              )
            }
            onClose={() => setActiveProofViewer(null)}
            ariaLabel={`${activeProofViewer.checkpointName} proof photos`}
            getDownloadFilename={(_photo, i) => {
              const slug = activeProofViewer.checkpointName
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "")
              return `${slug}-${i + 1}.jpg`
            }}
          />
        )}
      </div>
      <Modal
        open={Boolean(loadingPromptBatch)}
        onClose={() => {
          setLoadingPromptBatch(null)
          setLoadingError(null)
        }}
        title="Mark as Loaded"
        hideHeader
        compact
        panelClassName="max-w-[30rem]! pb-3"
      >
        {loadingPromptBatch && (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault()
              const parsedCounts: Record<string, number> = {}
              for (const item of loadingPromptBatch.items) {
                const raw = (loadingCounts[item.manifestLineId] ?? "").trim()
                const num = raw === "" ? Number.NaN : Number(raw)
                if (!Number.isInteger(num) || num < 0) {
                  setLoadingError(
                    `Enter a valid whole-number loaded quantity (0 or more) for "${item.name}".`,
                  )
                  return
                }
                parsedCounts[item.manifestLineId] = num
              }
              setLoadingError(null)
              const res = await onMarkLoaded(loadingPromptBatch, parsedCounts)
              if (res && !res.ok) {
                setLoadingError(res.error || "Could not mark truck as loaded.")
                return
              }
              setLoadingPromptBatch(null)
              setLoadingError(null)
            }}
          >
            <div className="-mx-5 flex items-start justify-between gap-3 border-b border-line px-5 pb-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-base font-semibold text-foreground">Mark as Loaded</h2>
                  <span className="rounded-full border border-line bg-elev px-2.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
                    {loadingPromptBatch.id}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {loadingPromptBatch.vehicleType} ({loadingPromptBatch.plateNumber || "No plate"}) · Enter the actual loaded quantity for each cargo line.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => {
                  setLoadingPromptBatch(null)
                  setLoadingError(null)
                }}
                className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-elev/60 text-muted-foreground hover:bg-elev hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X size={16} />
              </button>
            </div>
            {loadingError && (
              <div
                role="alert"
                className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
              >
                {loadingError}
              </div>
            )}
            <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
              {loadingPromptBatch.items.map((item) => {
                const manifestLine = manifest.find((m) => m.lineId === item.manifestLineId)
                const savedCount =
                  loadingPromptBatch.loadedAt || item.actualQty > 0
                    ? item.actualQty
                    : manifestLine?.loadingCounted
                      ? manifestLine.loadedQty
                      : 0
                const raw = (loadingCounts[item.manifestLineId] ?? "").trim()
                const num = raw === "" ? Number.NaN : Number(raw)
                const isShort = Number.isInteger(num) && num >= 0 && num < item.plannedQty
                const isOver = Number.isInteger(num) && num > item.plannedQty
                return (
                  <div
                    key={item.manifestLineId}
                    className="rounded-xl border border-line bg-elev/40 px-3.5 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="break-words text-sm font-semibold text-foreground">{item.name}</div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <span className="rounded-full border border-line bg-elev px-2 py-0.5 font-mono text-[11px]">{item.itemCode}</span>
                          <span>Planned: {item.plannedQty}</span>
                          <span>Saved: {savedCount}</span>
                        </div>
                      </div>
                      <label className="flex w-[5.5rem] shrink-0 flex-col gap-1">
                        <span className="text-[11px] font-medium text-muted-foreground">
                          Loaded qty
                        </span>
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          step={1}
                          aria-label={`Actual loaded quantity for ${item.name}`}
                          value={loadingCounts[item.manifestLineId] ?? ""}
                          onChange={(e) =>
                            setLoadingCounts((prev) => ({
                              ...prev,
                              [item.manifestLineId]: e.target.value,
                            }))
                          }
                          className="tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                        />
                      </label>
                    </div>
                    {isShort && (
                      <p className="mt-2 text-[11px] text-warning">
                        Short by {item.plannedQty - num} — enter {item.plannedQty} or update the truck plan before marking Loaded.
                      </p>
                    )}
                    {isOver && (
                      <p className="mt-2 text-[11px] text-danger">
                        Exceeds this truck&apos;s planned quantity ({item.plannedQty}).
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
            <div className="-mx-5 flex flex-wrap justify-end gap-2 border-t border-line px-5 pt-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setLoadingPromptBatch(null)
                  setLoadingError(null)
                }}
              >
                Cancel
              </Button>
              <Button type="submit">Mark as loaded</Button>
            </div>
          </form>
        )}
      </Modal>
      <Modal
        open={Boolean(pullOutPromptBatch)}
        onClose={() => {
          setPullOutPromptBatch(null)
          setPullOutError(null)
          setPullOutPendingSave(false)
          setPullOutCompressing(false)
        }}
        title="Start return"
        hideHeader
        compact
        panelClassName="pb-3"
      >
        {pullOutPromptBatch && (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault()
              if (pullOutCompressing || pullOutPhotos.length === 0) return
              if (pullOutPendingSave) {
                if (onRetryPersistPullOut) {
                  const retryRes = await onRetryPersistPullOut(pullOutPromptBatch)
                  if (retryRes.status !== "saved") {
                    setPullOutError(
                      retryRes.error ||
                      "Changes are kept in memory, but saving to browser storage failed. Please retry.",
                    )
                    return
                  }
                }
                setPullOutPromptBatch(null)
                setPullOutError(null)
                setPullOutPendingSave(false)
                return
              }
              setPullOutError(null)
              const res = await onStartReturn(pullOutPromptBatch, {
                photoUrls: pullOutPhotos.map((photo) => photo.src),
                notes: pullOutNotes,
              })
              if (res && !res.ok) {
                setPullOutError(
                  res.error || "Could not confirm Post-Event Pull-Out.",
                )
                return
              }
              if (res && res.savedToStorage === false) {
                setPullOutPendingSave(true)
                setPullOutError(
                  res.persistenceWarning ||
                  "Post-Event Pull-Out recorded in memory, but saving to browser storage failed. Click Retry save to persist.",
                )
                return
              }
              setPullOutPromptBatch(null)
              setPullOutError(null)
              setPullOutPendingSave(false)
            }}
          >
            <div className="-mx-5 flex items-start justify-between gap-3 border-b border-line px-5 pb-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-base font-semibold text-foreground">Start return</h2>
                  <span className="rounded-full border border-line bg-elev px-2.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
                    {pullOutPromptBatch.id}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Recording on behalf of Ground Crew · Photo required
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => {
                  setPullOutPromptBatch(null)
                  setPullOutError(null)
                  setPullOutPendingSave(false)
                  setPullOutCompressing(false)
                }}
                className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-elev/60 text-muted-foreground hover:bg-elev hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X size={16} />
              </button>
            </div>
            {pullOutError && (
              <div
                role="alert"
                className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
              >
                {pullOutError}
              </div>
            )}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold text-foreground">Post-Event Pull-Out Photos</span>
                {pullOutPhotos.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-8 px-3 text-xs"
                    disabled={pullOutCompressing || pullOutPendingSave}
                    onClick={() => {
                      replacePullOutPhotos.current = false
                      pullOutFileInputRef.current?.click()
                    }}
                  >
                    {pullOutCompressing ? "Compressing photos…" : "Add photos"}
                  </Button>
                )}
              </div>
              <input
                ref={pullOutFileInputRef}
                type="file"
                accept="image/*"
                aria-label="Post-Event Pull-Out Photos"
                multiple
                disabled={pullOutCompressing || pullOutPendingSave}
                className="sr-only"
                onChange={async (e) => {
                  const input = e.currentTarget
                  const files = Array.from(input.files ?? [])
                  const replace = replacePullOutPhotos.current
                  replacePullOutPhotos.current = false
                  if (files.length === 0) return
                  setPullOutCompressing(true)
                  setPullOutError(null)
                  try {
                    const compressed = await Promise.all(
                      files.map(async (file) => ({
                        src: await compressImageToDataUrl(file),
                        name: file.name,
                        typeLabel: (file.type.split("/")[1] || "Image").toUpperCase(),
                      })),
                    )
                    setPullOutPhotos((photos) => replace ? compressed : [...photos, ...compressed])
                  } catch {
                    setPullOutError(
                      "Could not compress the selected image. Choose another photo.",
                    )
                  } finally {
                    input.value = ""
                    setPullOutCompressing(false)
                  }
                }}
              />
              {pullOutPhotos.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-line bg-elev/30 p-3.5">
                  <span className="text-xs text-muted-foreground">
                    {pullOutCompressing ? "Compressing photos…" : "Select at least one photo."}
                  </span>
                  <Button type="button" variant="outline" className="h-8 px-3 text-xs"
                    disabled={pullOutCompressing || pullOutPendingSave}
                    onClick={() => {
                      replacePullOutPhotos.current = false
                      pullOutFileInputRef.current?.click()
                    }}
                  >
                    Choose photos
                  </Button>
                </div>
              ) : pullOutPhotos.map((photo, index) => (
                <CheckpointPhotoCard
                  key={`${photo.name}-${index}`}
                  {...photo}
                  disabled={pullOutCompressing || pullOutPendingSave}
                  onReplace={index === 0 ? () => {
                    replacePullOutPhotos.current = true
                    pullOutFileInputRef.current?.click()
                  } : undefined}
                  replaceLabel={pullOutPhotos.length > 1 ? "Replace all" : "Replace"}
                  onRemove={() => setPullOutPhotos((photos) => photos.filter((_, i) => i !== index))}
                />
              ))}
            </div>
            <label className="block space-y-2">
              <div className="flex items-center justify-between gap-2 text-sm font-semibold text-foreground">
                <span>Notes</span>
                <span className="text-xs font-normal text-muted-foreground">Optional</span>
              </div>
              <textarea
                rows={3}
                value={pullOutNotes}
                disabled={pullOutPendingSave}
                onChange={(e) => setPullOutNotes(e.target.value)}
                placeholder="Pull-out confirmation note…"
                className="w-full resize-y rounded-xl border border-line bg-elev/40 px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              />
            </label>
            <div className="-mx-5 flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 pt-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setPullOutPromptBatch(null)
                  setPullOutError(null)
                  setPullOutPendingSave(false)
                  setPullOutCompressing(false)
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={pullOutCompressing || pullOutPhotos.length === 0}
              >
                {pullOutError || pullOutPendingSave
                  ? "Retry save"
                  : "Confirm pull-out"}
              </Button>
            </div>
          </form>
        )}
      </Modal>
      <Modal
        open={Boolean(deliveryPrompt)}
        onClose={() => {
          setDeliveryPrompt(null)
          setDeliveryError(null)
          setDeliveryPendingSave(false)
          setDeliveryCompressing(false)
          setDeliveryFileMeta(null)
        }}
        title={deliveryPrompt ? `Record ${deliveryPrompt.checkpoint}` : "Record Arrival"}
        hideHeader
        compact
        panelClassName="pb-3"
      >
        {deliveryPrompt && (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault()
              if (deliveryCompressing || !deliveryPhotoUrl.trim()) return
              if (deliveryPendingSave) {
                if (onRetryPersistArrival) {
                  const retryRes = await onRetryPersistArrival(
                    deliveryPrompt.batch,
                    deliveryPrompt.checkpoint,
                  )
                  if (retryRes.status !== "saved") {
                    setDeliveryError(
                      retryRes.error ||
                      "Changes are kept in memory, but saving to browser storage failed. Please retry.",
                    )
                    return
                  }
                }
                setDeliveryPrompt(null)
                setDeliveryError(null)
                setDeliveryPendingSave(false)
                setDeliveryFileMeta(null)
                return
              }
              setDeliveryError(null)
              if (onRecordArrival) {
                const res = await onRecordArrival(
                  deliveryPrompt.batch,
                  deliveryPrompt.checkpoint,
                  {
                    photoUrl: deliveryPhotoUrl,
                    notes: deliveryNotes,
                  },
                )
                if (res && !res.ok) {
                  setDeliveryError(
                    res.error || `Could not record ${deliveryPrompt.checkpoint}.`,
                  )
                  return
                }
                if (res && res.savedToStorage === false) {
                  setDeliveryPendingSave(true)
                  setDeliveryError(
                    res.persistenceWarning ||
                    "Checkpoint recorded in memory, but saving to browser storage failed. Click Retry save to persist.",
                  )
                  return
                }
              } else if (deliveryPrompt.checkpoint === "Venue Arrival") {
                onMarkDelivered(deliveryPrompt.batch, {
                  photoUrl: deliveryPhotoUrl,
                  notes: deliveryNotes,
                })
              }
              setDeliveryPrompt(null)
              setDeliveryError(null)
              setDeliveryPendingSave(false)
              setDeliveryFileMeta(null)
            }}
          >
            <div className="-mx-5 flex items-start justify-between gap-3 border-b border-line px-5 pb-4">
              <div className="min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                  <h2 className="text-base font-semibold text-foreground">
                    Record {deliveryPrompt.checkpoint}
                  </h2>
                  <span className="inline-flex items-center rounded-full border border-line bg-elev px-2.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
                    {deliveryPrompt.batch.id}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Recording on behalf of Ground Crew · Photo required
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDeliveryPrompt(null)
                  setDeliveryError(null)
                  setDeliveryPendingSave(false)
                  setDeliveryCompressing(false)
                  setDeliveryFileMeta(null)
                }}
                aria-label="Close"
                className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-elev/60 text-muted-foreground hover:bg-elev hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X size={16} />
              </button>
            </div>
            {deliveryError && (
              <div
                role="alert"
                className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
              >
                {deliveryError}
              </div>
            )}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-foreground">
                  {deliveryPrompt.checkpoint} Photo
                </span>
              </div>
              <input
                ref={deliveryFileInputRef}
                type="file"
                accept="image/*"
                aria-label={`${deliveryPrompt.checkpoint} Photo`}
                disabled={deliveryCompressing || deliveryPendingSave}
                className="sr-only"
                onChange={async (e) => {
                  const input = e.currentTarget
                  const file = input.files?.[0]
                  if (!file) {
                    return
                  }
                  const ext = file.name.split(".").pop()
                  const typeLabel = (
                    file.type.split("/")[1] ||
                    ext ||
                    "IMAGE"
                  ).toUpperCase()
                  setDeliveryCompressing(true)
                  setDeliveryError(null)
                  try {
                    const compressed = await compressImageToDataUrl(file)
                    setDeliveryPhotoUrl(compressed)
                    setDeliveryFileMeta({
                      name: file.name,
                      typeLabel,
                    })
                  } catch {
                    setDeliveryPhotoUrl("")
                    setDeliveryFileMeta(null)
                    input.value = ""
                    setDeliveryError(
                      "Could not compress the selected image. Choose another photo.",
                    )
                  } finally {
                    setDeliveryCompressing(false)
                  }
                }}
              />
              {deliveryPhotoUrl ? (
                <CheckpointPhotoCard
                  src={deliveryPhotoUrl}
                  name={deliveryFileMeta?.name || `${deliveryPrompt.checkpoint} photo`}
                  typeLabel={deliveryFileMeta?.typeLabel || "IMAGE"}
                  disabled={deliveryCompressing || deliveryPendingSave}
                  onReplace={() => deliveryFileInputRef.current?.click()}
                  onRemove={() => {
                    setDeliveryPhotoUrl("")
                    setDeliveryFileMeta(null)
                    if (deliveryFileInputRef.current) deliveryFileInputRef.current.value = ""
                  }}
                />
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-line bg-elev/30 p-3.5">
                  <span className="text-xs text-muted-foreground">
                    {deliveryCompressing
                      ? "Compressing photo…"
                      : "Select a photo to upload."}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={deliveryCompressing || deliveryPendingSave}
                    onClick={() => deliveryFileInputRef.current?.click()}
                    className="h-8 px-3 text-xs"
                  >
                    Choose photo
                  </Button>
                </div>
              )}
            </div>
            <label className="block space-y-2">
              <div className="flex items-center justify-between gap-2 text-sm font-semibold text-foreground">
                <span>Notes</span>
                <span className="text-xs font-normal text-muted-foreground">Optional</span>
              </div>
              <textarea
                rows={3}
                value={deliveryNotes}
                disabled={deliveryPendingSave}
                onChange={(e) => setDeliveryNotes(e.target.value)}
                placeholder="Backup confirmation note…"
                className="w-full resize-y rounded-xl border border-line bg-elev/40 px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              />
            </label>
            <div className="-mx-5 flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 pt-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDeliveryPrompt(null)
                  setDeliveryError(null)
                  setDeliveryPendingSave(false)
                  setDeliveryCompressing(false)
                  setDeliveryFileMeta(null)
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={deliveryCompressing || !deliveryPhotoUrl.trim()}
              >
                {deliveryError || deliveryPendingSave
                  ? "Retry save"
                  : "Confirm arrival"}
              </Button>
            </div>
          </form>
        )}
      </Modal>
      <Modal
        open={Boolean(editingBatch)}
        onClose={closeEditModal}
        title="Edit Batch Details"
        hideHeader
        compact
        panelClassName="pb-3"
      >
        {editingBatch && (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              submitBatchEdit()
            }}
          >
            <div className="-mx-5 flex items-center justify-between gap-3 border-b border-line px-5 pb-4">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                <h2 className="text-base font-semibold text-foreground">
                  Edit Batch Details
                </h2>
                <span className="inline-flex items-center rounded-full border border-line bg-elev px-2.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
                  {editingBatch.id}
                </span>
              </div>
              <button
                type="button"
                onClick={closeEditModal}
                aria-label="Close"
                className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-elev hover:text-foreground"
              >
                <X size={16} />
              </button>
            </div>
            {editError && (
              <div
                role="alert"
                className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
              >
                {editPendingSave
                  ? `Changes are kept in memory, but saving to browser storage is pending: ${editError}`
                  : editError}
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Vehicle Type">
                <div className="relative">
                  <Truck
                    size={15}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    className="pl-9"
                    value={editVehicle}
                    onChange={(e) => setEditVehicle(e.target.value)}
                    required
                  />
                </div>
              </Field>
              <Field label="Plate Number">
                <Input
                  value={editPlate}
                  onChange={(e) => setEditPlate(e.target.value)}
                  required
                />
              </Field>
            </div>
            <Field label="Driver Name">
              <div className="relative">
                <UserRound
                  size={15}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  className="pl-9"
                  value={editDriver}
                  onChange={(e) => setEditDriver(e.target.value)}
                  placeholder="Unassigned"
                />
              </div>
            </Field>
            <div className="-mx-5 flex flex-wrap justify-end gap-2 border-t border-line px-5 pt-3">
              <Button type="button" variant="outline" onClick={closeEditModal}>Cancel</Button>
              {editPendingSave && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={submitBatchEdit}
                >
                  Retry save
                </Button>
              )}
              <Button type="submit">{editPendingSave ? "Save & retry" : "Save changes"}</Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  )
}
