import { useEffect, useRef, useState } from "react"
import {
  ArrowRight,
  CalendarDays,
  Camera,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Flag,
  MapPin,
  Truck,
} from "lucide-react"
import {
  saveVenueNote,
  confirmPostEventPullOut,
  useOperationsStore,
  submitFieldIncidentReport,
  type VenueNote,
  submitArrivalCheckpoint,
  type DispatchBatchRecord,
  type OpsActor,
} from "../../operations/store"
import type { CrewEntry } from "./workspace"
import { notifyGroundCrewResult, useGroundCrewNotify } from "./feedback"
import { onsiteStages, stageNames, type Stage } from "./events"
import { captureLocation } from "./stage-record"
import { lockModalScroll } from "./modal-scroll"
import { compressImageToDataUrl } from "./ground-crew-model"
import { getCheckpointPhotos, ReferencePhotoViewer } from "./reference-photos"
import CheckpointHistory from "./CheckpointHistory"
import "./truck-loading.css"

type Props = {
  phase: "arrival" | "pullout"
  entry: CrewEntry
  actor: OpsActor
  trucks: DispatchBatchRecord[]
  busy: boolean
  onBack: () => void
  onStageChange: (stage: Stage) => void
}

type TruckItem = DispatchBatchRecord["items"][number]

type ReportTarget = {
  truckId: string
  item: TruckItem
  maxQty: number
}

function formatCheckpointTime(value: string) {
  return new Date(value).toLocaleTimeString("en-US", {
    timeZone: "Asia/Manila",
    hour: "numeric",
    minute: "2-digit",
  })
}

function isBatchReturnPhase(batch: DispatchBatchRecord) {
  return (
    Boolean(batch.postEventPullOut) ||
    Boolean(batch.returnStartedAt) ||
    batch.stage === "Return loading" ||
    batch.stage === "Return in transit" ||
    batch.stage === "Returned"
  )
}

export default function TruckChecklist({
  phase,
  entry,
  actor,
  trucks,
  busy,
  onBack,
  onStageChange,
}: Props) {
  const {
    event,
    scope: { order, isOnsiteLead },
  } = entry
  const notify = useGroundCrewNotify()

  const pullout = phase === "pullout"
  const completedLabel = pullout ? "Pulled out" : "Arrived"
  const action = pullout ? "pull-out" : "arrival"
  const [flags, setFlags] = useState<VenueNote[]>([])
  const closed = order.warehouseClosed
  const hasTrucks = trucks.length > 0
  const recorded = Boolean(
    pullout ? order.postEventPullOut : order.venueArrival,
  )
  const history = useOperationsStore().incidentReports.filter(
    (r) =>
      r.eventId === event.id &&
      (pullout
        ? r.checkpoint !== "Venue Arrival"
        : r.checkpoint === "Venue Arrival") &&
      r.reportSource !== "auto-return-checklist",
  )
  const incidents = pullout
    ? history.filter(
        (r) =>
          r.checkpoint === "Event Hours" && r.resolutionType !== "Recovered",
      )
    : []
  const [selected, select] = useState("")
  const [marks, setMarks] = useState<Set<string>>(new Set())
  const [photosByTruck, setPhotosByTruck] = useState<Record<string, File[]>>({})
  const [photoUrlsByTruck, setPhotoUrlsByTruck] =
    useState<Record<string, string[]>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [photoError, setPhotoError] = useState("")

  // Report bottom sheet state
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null)
  const [reportType, setReportType] = useState<"Missing" | "Damaged">("Missing")
  const [reportQty, setReportQty] = useState(1)
  const [reportNote, setReportNote] = useState("")
  const [reportNoteError, setReportNoteError] = useState(false)
  const [reportPhotos, setReportPhotos] = useState<File[]>([])
  const [savedUrls, setSavedUrls] = useState<string[]>([])
  const [reportPhotoUrls, setReportPhotoUrls] = useState<string[]>([])
  const [reportPhotoError, setReportPhotoError] = useState("")
  const [submittingReport, setSubmittingReport] = useState(false)

  const [viewer, setViewer] = useState<{
    label: string
    photos: string[]
    index: number
  } | null>(null)

  const dialog = useRef<HTMLDialogElement>(null)
  const reportDialog = useRef<HTMLDialogElement>(null)
  const truckPhotoInput = useRef<HTMLInputElement>(null)
  const reportPhotoInput = useRef<HTMLInputElement>(null)

  // Manage object URLs for draft truck proof photos
  useEffect(() => {
    const next: Record<string, string[]> = {}
    const created: string[] = []
    for (const [truckId, files] of Object.entries(photosByTruck)) {
      const urls = files.map((f) => {
        const u = URL.createObjectURL(f)
        created.push(u)
        return u
      })
      next[truckId] = urls
    }
    setPhotoUrlsByTruck(next)
    return () => {
      created.forEach((u) => URL.revokeObjectURL(u))
    }
  }, [photosByTruck])

  // Manage object URLs for draft report photos
  useEffect(() => {
    const urls = reportPhotos.map((f) => URL.createObjectURL(f))
    setReportPhotoUrls(urls)
    return () => {
      urls.forEach((u) => URL.revokeObjectURL(u))
    }
  }, [reportPhotos])

  const rows = trucks.map((truck, index) => {
    const completed =
      isBatchReturnPhase(truck) ||
      (!pullout && (Boolean(truck.venueArrival) || truck.stage === "Delivered"))
    const completedAt = pullout
      ? (truck.postEventPullOut?.confirmedAt ?? truck.returnStartedAt)
      : truck.venueArrival?.submittedAt
    const draftPhotos = photosByTruck[truck.id] ?? []
    const savedPhotos = completed
      ? getCheckpointPhotos(
          pullout ? truck.postEventPullOut : truck.venueArrival,
        )
      : []

    const assets = truck.items.map((item) => {
      const key = JSON.stringify([
        truck.id,
        item.manifestLineId,
        item.plannedQty,
      ])
      const qty =
        (pullout ? item.returnPlannedQty : undefined) ??
        (item.actualQty || item.plannedQty)
      const matches = (note: VenueNote) =>
        note.batchId === truck.id && note.lineId === item.manifestLineId
      const reminder = order.venueNotes?.find(matches)
      const filed = incidents.find(
        (r) => r.batchId === truck.id && r.itemCode === item.itemCode,
      )
      const report = !pullout
        ? reminder
        : filed
          ? {
              type: filed.reportType === "Damage" ? "Damaged" : "Missing",
              quantity: filed.quantity,
              note: filed.description,
              photoUrls:
                filed.photoUrls ?? (filed.photoUrl ? [filed.photoUrl] : []),
            }
          : completed
            ? undefined
            : flags.find(matches)
      const flagged = Boolean(report)
      const checked = !flagged && (completed || marks.has(key))
      const resolved = checked || flagged
      return {
        ...item,
        key,
        qty,
        report,
        reminder,
        filed,
        flagged,
        checked,
        resolved,
      }
    })

    const resolvedCount = assets.filter((a) => a.resolved).length
    const photoCount = completed ? savedPhotos.length : draftPhotos.length
    const allResolved = assets.length > 0 && resolvedCount === assets.length
    const ready = !completed && allResolved && photoCount >= 1
    const status = completed
      ? completedLabel
      : ready
        ? "Ready"
        : resolvedCount > 0 || photoCount > 0
          ? "Checking"
          : "Pending"

    return {
      truck,
      number: index + 1,
      completedAt,
      assets,
      resolvedCount,
      allResolved,
      photoCount,
      draftPhotos,
      savedPhotos,
      completed,
      ready,
      status,
    }
  })

  const active = rows.find((r) => r.truck.id === selected)
  const open = !!active
  const reportOpen = !!reportTarget && !closed && !!active && !active.completed
  const working = busy || saving || submittingReport
  const unlocked = !entry.locks[phase] && !order.warehouseClosed
  const canEdit = isOnsiteLead && unlocked
  const canFlag = canEdit || (pullout && unlocked)

  useEffect(() => {
    if (!open || !dialog.current) return
    const node = dialog.current
    const unlock = lockModalScroll()
    node.showModal()
    return () => {
      node.close()
      unlock()
    }
  }, [open])

  useEffect(() => {
    if (!reportOpen || !reportDialog.current) return
    const node = reportDialog.current
    node.showModal()
    return () => {
      node.close()
    }
  }, [reportOpen])

  function show(id: string) {
    if (working) return
    setError("")
    setPhotoError("")
    select(id)
  }

  function handleTruckPhotoSelect(fileList: FileList | null) {
    if (!active || !fileList?.length) return
    const selectedFiles = Array.from(fileList)
    if (selectedFiles.some((f) => !f.type.startsWith("image/"))) {
      setPhotoError("Choose image files only.")
      return
    }
    if (selectedFiles.some((f) => f.size > 8 * 1024 * 1024)) {
      setPhotoError("Only images up to 8 MB.")
      return
    }
    const existing = photosByTruck[active.truck.id] ?? []
    if (existing.length + selectedFiles.length > 5) {
      setPhotoError("You can add up to 5 photos.")
      return
    }
    setPhotoError("")
    setPhotosByTruck((prev) => ({
      ...prev,
      [active.truck.id]: [...(prev[active.truck.id] ?? []), ...selectedFiles],
    }))
  }

  function handleReportPhotoSelect(fileList: FileList | null) {
    if (!fileList?.length) return
    const selectedFiles = Array.from(fileList)
    if (selectedFiles.some((f) => !f.type.startsWith("image/"))) {
      setReportPhotoError("Choose image files only.")
      return
    }
    if (selectedFiles.some((f) => f.size > 8 * 1024 * 1024)) {
      setReportPhotoError("Only images up to 8 MB.")
      return
    }
    if (savedUrls.length + reportPhotos.length + selectedFiles.length > 3) {
      setReportPhotoError("You can add up to 3 photos.")
      return
    }
    setReportPhotoError("")
    setReportPhotos((prev) => [...prev, ...selectedFiles])
  }

  function openReport(truckId: string, item: TruckItem, maxQty: number) {
    if (!canFlag || working) return
    setReportTarget({ truckId, item, maxQty })
    const matches = (n: VenueNote) =>
      n.batchId === truckId && n.lineId === item.manifestLineId
    const existing =
      (pullout && flags.find(matches)) || order.venueNotes?.find(matches)
    setReportType(existing?.type ?? "Missing")
    setReportQty(Math.min(maxQty, existing?.quantity ?? 1))
    setReportNote(existing?.note ?? "")
    setSavedUrls(existing?.photoUrls ?? [])
    setReportNoteError(false)
    setReportPhotos([])
    setReportPhotoError("")
  }

  function closeReport() {
    if (submittingReport) return
    setReportTarget(null)
  }

  async function submitReport() {
    if (
      !reportTarget ||
      submittingReport ||
      !canFlag ||
      active?.completed ||
      !active
    )
      return
    const trimmed = reportNote.trim()
    if (!trimmed) {
      setReportNoteError(true)
      return
    }
    if (
      pullout &&
      reportType === "Damaged" &&
      !savedUrls.length &&
      !reportPhotos.length
    ) {
      setReportPhotoError("Add a photo of the damage.")
      return
    }
    setSubmittingReport(true)
    try {
      const photoUrls =
        reportType === "Damaged"
          ? [
              ...savedUrls,
              ...(await Promise.all(
                reportPhotos.map((f) => compressImageToDataUrl(f)),
              )),
            ]
          : []
      const { truckId, item } = reportTarget
      const target = { batchId: truckId, lineId: item.manifestLineId }
      const data = {
        type: reportType,
        name: item.name,
        quantity: reportQty,
        note: trimmed,
        photoUrls,
      }
      if (!pullout) {
        const result = await saveVenueNote(actor, event.id, target, data)
        if (
          !notifyGroundCrewResult(
            notify,
            result,
            "Flag saved for Post-Event Pull-Out.",
          )
        )
          return
      } else if (!isOnsiteLead) {
        const result = await submitFieldIncidentReport(actor, {
          eventId: event.id,
          batchId: truckId,
          checkpoint: "Event Hours",
          itemCode: item.itemCode,
          itemName: item.name,
          quantity: reportQty,
          reportType: reportType === "Damaged" ? "Damage" : "Missing",
          description: trimmed,
          photoUrl: photoUrls[0] ?? "",
          photoUrls,
        })
        if (!notifyGroundCrewResult(notify, result, "Reported to Warehouse."))
          return
      } else {
        setFlags((prev) => [
          ...prev.filter(
            (n) => n.batchId !== truckId || n.lineId !== target.lineId,
          ),
          { ...target, ...data },
        ])
      }
      const targetKey = JSON.stringify([
        truckId,
        item.manifestLineId,
        item.plannedQty,
      ])
      setMarks((prev) => {
        const next = new Set(prev)
        next.delete(targetKey)
        return next
      })
      setReportTarget(null)
    } catch {
      notify("Could not save the item flag.")
    } finally {
      setSubmittingReport(false)
    }
  }

  async function toggleItem(
    truckId: string,
    item: TruckItem,
    key: string,
    flagged: boolean,
  ) {
    if (flagged && pullout) {
      setFlags((prev) =>
        prev.filter(
          (n) => n.batchId !== truckId || n.lineId !== item.manifestLineId,
        ),
      )
    } else if (flagged) {
      setSubmittingReport(true)
      try {
        const result = await saveVenueNote(actor, event.id, {
          batchId: truckId,
          lineId: item.manifestLineId,
        })
        if (!notifyGroundCrewResult(notify, result, "Flag cleared.")) return
      } catch {
        notify("Could not clear the flag.")
        return
      } finally {
        setSubmittingReport(false)
      }
    }
    setMarks((prev) => {
      const next = new Set(prev)
      if (!flagged && next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  async function confirmTruck() {
    if (!active || !canEdit || working || !active.ready || active.completed)
      return
    const { truck, draftPhotos } = active
    setSaving(true)
    setError("")
    try {
      const [location, photoUrls] = await Promise.all([
        captureLocation(),
        Promise.all(draftPhotos.map((f) => compressImageToDataUrl(f))),
      ])
      const evidence = {
        batchId: truck.id,
        location,
        photoUrl: photoUrls[0],
        photoUrls,
        notes: "",
      }
      const result = pullout
        ? await confirmPostEventPullOut(actor, event.id, {
            ...evidence,
            flags: flags.filter(
              (n) =>
                n.batchId === truck.id &&
                active.assets.some(
                  (a) => a.manifestLineId === n.lineId && !a.filed,
                ),
            ),
          })
        : await submitArrivalCheckpoint(actor, {
            ...evidence,
            eventId: event.id,
            checkpoint: "Venue Arrival",
          })
      if (
        !notifyGroundCrewResult(
          notify,
          result,
          `${truck.id} ${action} confirmed.`,
        )
      ) {
        setError(
          result.ok
            ? "Could not verify the save. Check browser storage."
            : result.error,
        )
        return
      }
      if (pullout)
        setFlags((prev) => prev.filter((n) => n.batchId !== truck.id))
      setPhotosByTruck((prev) => {
        const next = { ...prev }
        delete next[truck.id]
        return next
      })
    } catch {
      setError("Could not confirm this truck. Check the photos and try again.")
    } finally {
      setSaving(false)
    }
  }

  const totalTrucks = rows.length
  const completedTrucks = rows.filter((r) => r.completed).length
  const totalAssets = rows.reduce((sum, r) => sum + r.assets.length, 0)
  const totalChecked = rows.reduce((sum, r) => sum + r.resolvedCount, 0)
  const allComplete = totalTrucks > 0 && completedTrucks === totalTrucks
  const started = totalChecked > 0 || completedTrucks > 0

  function badge(status: string) {
    const cls =
      status === completedLabel
        ? "arrived-badge"
        : status === "Pending"
          ? "pending-badge"
          : "checking-badge"
    return <span className={cls}>{status}</span>
  }

  const showSavedRecord = closed ? allComplete || recorded : !hasTrucks && recorded
  const summaryTitle = closed
    ? "Event closed"
    : allComplete
      ? pullout
        ? "All trucks pulled out"
        : "All trucks arrived"
      : started
        ? pullout
          ? "Pull-out in progress"
          : "Check-in in progress"
        : "Not yet submitted"

  const summaryDetail = closed
    ? "Saved event record · Read-only"
    : allComplete
      ? pullout
        ? "Ready to finish Pull-Out"
        : "Venue arrival complete · Post-Event Pull-Out unlocked"
      : started
        ? `${totalChecked} of ${totalAssets} assets checked · ${completedTrucks} of ${totalTrucks} ${
            pullout ? "completed" : "arrived"
          }`
        : pullout
          ? "Confirm each return truck’s assets and proof photos"
          : isOnsiteLead
            ? "Confirm each truck's assets and proof photos to unlock Pull-Out"
            : "Your Event Lead confirms venue arrival per truck"

  const reportPreviews = [...savedUrls, ...reportPhotoUrls]
  const photoCount = savedUrls.length + reportPhotos.length
  const activeDraftUrls = active
    ? (photoUrlsByTruck[active.truck.id] ?? [])
    : []
  const activeThumbUrls = active
    ? active.completed
      ? active.savedPhotos
      : activeDraftUrls
    : []

  return (
    <div
      className={
        (pullout ? "gc-dispatch gc-arrival gc-pullout" : "gc-dispatch gc-arrival") +
        (closed ? " gc-closed" : "")
      }
    >
      <div className="app-screen">
        <header className="ios-navbar">
          <button
            type="button"
            className="ios-back-btn"
            onClick={onBack}
            aria-label="Back to Events list"
          >
            <ChevronLeft size={20} strokeWidth={2.4} aria-hidden="true" />
            <span>Back</span>
          </button>
        </header>

        <div className="app-content">
          <section className="event-header">
            <div className="event-meta-top">
              <span className="event-eyebrow">
                {order.theme && order.theme + " · "}
                <span className="nav-order-id">{order.id}</span>
              </span>
              <span className="status-chip">
                <span className="status-dot" aria-hidden="true" />
                {event.status}
              </span>
            </div>
            <h1 className="event-title">{event.name}</h1>
            <div className="event-info-list">
              {event.onsite && (
                <div className="event-info-row">
                  <MapPin size={14} strokeWidth={1.8} aria-hidden="true" />
                  <span>{event.venue}</span>
                </div>
              )}
              <div className="event-info-row">
                <CalendarDays size={14} strokeWidth={1.8} aria-hidden="true" />
                <span>
                  {event.date}
                  {event.onsite && " · " + event.time}
                </span>
              </div>
            </div>
          </section>

          <section className="stepper-card" aria-label="Event workflow stages">
            <div className="stepper-line" aria-hidden="true" />
            {onsiteStages.map((stage, index) => {
              const done =
                stage === phase
                  ? allComplete ||
                    Boolean(entry.stages.records[phase]?.completed)
                  : Boolean(entry.stages.records[stage]?.completed ||
                      (closed && stage === "loading" && entry.stages.dispatchConfirmedAt))
              const current = stage === phase && !done
              const lock = entry.locks[stage]
              return (
                <button
                  key={stage}
                  type="button"
                  className={`step-item${
                    done ? " is-done" : current ? " is-active" : ""
                  }`}
                  aria-current={stage === phase ? "step" : undefined}
                  title={lock ?? stageNames[stage]}
                  disabled={!!lock || busy}
                  onClick={() => onStageChange(stage)}
                  aria-label={
                    lock ? `${stageNames[stage]} — ${lock}` : stageNames[stage]
                  }
                >
                  <span className="step-circle" aria-hidden="true">
                    {done ? <Check size={13} strokeWidth={3} /> : index + 1}
                  </span>
                  <span className="step-label">{stageNames[stage]}</span>
                </button>
              )
            })}
          </section>

          {entry.locks[phase] && (
            <p className="locked-note">{entry.locks[phase]}</p>
          )}

          <section className="workflow-card" aria-labelledby="arrivalHeading">
            <div className="workflow-head">
              <div className="workflow-head-top">
                <div>
                  <div className="workflow-eyebrow">
                    {pullout ? "POST-EVENT PULL-OUT" : "VENUE CHECK-IN"}
                  </div>
                  <h2 className="workflow-title" id="arrivalHeading">
                    {stageNames[phase]}
                  </h2>
                </div>
                {hasTrucks && (
                  <div className="workflow-tally">
                    <strong>
                      {completedTrucks} of {totalTrucks}{" "}
                      {totalTrucks === 1 ? "truck" : "trucks"}
                    </strong>
                    <span>
                      {totalChecked} of {totalAssets} checked
                    </span>
                  </div>
                )}
              </div>
              <p className="workflow-sub">
                Crew call {event.call || "not provided"} · Event {event.time}.{" "}
                {!hasTrucks || closed
                  ? null
                  : isOnsiteLead
                    ? pullout
                      ? "Tap a truck to check return assets and add 1–5 proof photos."
                      : "Tap a truck to check its assets and add 1–5 proof photos."
                    : `Tap a truck to view its assets. Your Event Lead confirms ${action}.`}
              </p>
            </div>

            {hasTrucks ? (
              <div
                className="truck-list"
                role="list"
                aria-label={
                  pullout ? "Return pull-out trucks" : "Arriving trucks"
                }
              >
                {rows.map(
                  ({
                    truck,
                    number,
                    assets,
                    resolvedCount,
                    completed,
                    completedAt,
                    status,
                  }) => {
                    const rowBadge =
                      !pullout && status === "Ready" ? "Checking" : status
                    return (
                      <button
                        type="button"
                        className="truck-row"
                        role="listitem"
                        key={truck.id}
                        aria-label={`${
                          pullout ? "Pull out" : "Check in"
                        } truck ${truck.id}, ${rowBadge}`}
                        onClick={() => show(truck.id)}
                      >
                        <span className="truck-left">
                          <span className="truck-icon-box">
                            <Truck size={18} strokeWidth={1.8} />
                          </span>
                          <span className="truck-info">
                            <span className="truck-title-line">
                              <span className="truck-id">{truck.id}</span>
                              <span className="truck-num">Truck {number}</span>
                            </span>
                            <span className="truck-meta">
                              {resolvedCount} of {assets.length} checked
                              {completed &&
                                completedAt &&
                                " · " + formatCheckpointTime(completedAt)}
                            </span>
                          </span>
                        </span>
                        <span className="truck-right">
                          {badge(rowBadge)}
                          <ChevronRight
                            className="truck-chevron"
                            size={16}
                            strokeWidth={2.2}
                          />
                        </span>
                      </button>
                    )
                  },
                )}
              </div>
            ) : (
              !recorded && (
                <div className="checkpoint-record" role="status">
                  <strong>
                    {closed
                      ? "No saved " + action + " confirmation"
                      : "Waiting for truck assignment"}
                  </strong>
                  {!closed && (
                    <span>
                      Trucks will appear here when Warehouse assigns them.
                    </span>
                  )}
                </div>
              )
            )}
            <CheckpointHistory
              entry={entry}
              phase={phase}
              reports={history}
              hasTrucks={hasTrucks}
              open={setViewer}
            />
          </section>

          {(hasTrucks || closed || recorded) && (
            <section className="saved-card" role="status">
              {allComplete || recorded ? (
                <CheckCircle2
                  className="saved-icon"
                  size={20}
                  style={{ color: "var(--status-done)" }}
                />
              ) : (
                <Clock3
                  className="saved-icon"
                  size={20}
                  style={{ color: started ? "var(--status-warn)" : undefined }}
                />
              )}
              <div className="saved-copy">
                <span className="saved-title">
                  {showSavedRecord
                    ? stageNames[phase] + " complete"
                    : summaryTitle}
                </span>
                <span className="saved-meta">
                  {showSavedRecord
                    ? "Saved event record · Read-only"
                    : summaryDetail}
                </span>
              </div>
            </section>
          )}

          {hasTrucks && !closed && (
            <button
              type="button"
              className="next-stage-btn"
              disabled={
                working ||
                !allComplete ||
                (!pullout && Boolean(entry.locks.pullout))
              }
              title={entry.locks.pullout ?? undefined}
              onClick={pullout ? onBack : () => onStageChange("pullout")}
            >
              <span>
                {pullout
                  ? allComplete
                    ? "Finish Post-Event Pull-Out"
                    : "Complete all trucks to finish Pull-Out"
                  : allComplete
                    ? "Continue to Post-Event Pull-Out"
                    : "Complete venue arrival to unlock Pull-Out"}
              </span>
              <ArrowRight size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Truck Check-In Bottom Sheet */}
      <dialog
        ref={dialog}
        aria-labelledby="gc-arrival-sheet-title"
        onCancel={(e) => {
          e.preventDefault()
          show("")
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) show("")
        }}
      >
        <div className="sheet-panel">
          <div className="sheet-grabber" aria-hidden="true" />
          <header className="sheet-header">
            <div className="sheet-title-group">
              <div className="sheet-title-row">
                <h2 className="sheet-title" id="gc-arrival-sheet-title">
                  {active?.truck.id}
                </h2>
                {active && badge(active.status)}
              </div>
              {active && (
                <span className="sheet-sub">
                  Truck {active.number} ·{" "}
                  {active.completed &&
                    active.completedAt &&
                    completedLabel +
                      " " +
                      formatCheckpointTime(active.completedAt) +
                      " · "}
                  {active.resolvedCount} of {active.assets.length} checked
                </span>
              )}
            </div>
            <button
              type="button"
              className="sheet-done-btn"
              disabled={working}
              onClick={() => show("")}
            >
              Done
            </button>
          </header>

          {active && (
            <>
              <div
                className="asset-group"
                aria-label="Assets in selected truck"
              >
                {active.assets.map((item) => {
                  const readOnlyRow = !canEdit || active.completed || working
                  return (
                    <div
                      key={item.key}
                      className={`arrival-asset-row${
                        item.checked ? " is-checked" : ""
                      }${item.flagged ? " is-flagged" : ""}`}
                    >
                      <button
                        type="button"
                        className="arrival-check-btn"
                        disabled={readOnlyRow || !!item.filed}
                        aria-pressed={item.checked}
                        onClick={() =>
                          toggleItem(
                            active.truck.id,
                            item,
                            item.key,
                            item.flagged,
                          )
                        }
                      >
                        <span className="arrival-check-box" aria-hidden="true">
                          {(item.checked || item.flagged) && (
                            <Check size={13} strokeWidth={3} />
                          )}
                        </span>
                        <span className="asset-copy">
                          <span className="asset-name">
                            {item.name} × {item.qty}
                          </span>
                        </span>
                      </button>
                      <div className="arrival-asset-actions">
                        {!closed && (!active.completed || item.flagged) && (
                          <button
                            type="button"
                            className={`arrival-flag-btn${
                              item.flagged ? " is-flagged" : ""
                            }`}
                            disabled={
                              !canFlag ||
                              active.completed ||
                              working ||
                              !!item.filed
                            }
                            aria-label={`Flag issue for ${item.name}`}
                            aria-pressed={item.flagged}
                            onClick={() =>
                              openReport(active.truck.id, item, item.qty)
                            }
                          >
                            <Flag size={15} strokeWidth={1.9} />
                          </button>
                        )}
                        <span className="arrival-state-label">
                          {item.checked
                            ? "Checked"
                            : item.flagged
                              ? "Flagged"
                              : "Not checked"}
                        </span>
                      </div>
                      {pullout &&
                        item.reminder &&
                        !active.completed &&
                        !item.report && (
                          <div className="arrival-note-line">
                            Venue note · {item.reminder.type} ×{" "}
                            {item.reminder.quantity} · {item.reminder.note}
                            {item.reminder.photoUrls.map((src, i) => (
                              <button
                                key={i}
                                type="button"
                                className="ml-1 align-middle"
                                onClick={() =>
                                  setViewer({
                                    label: item.name,
                                    photos: item.reminder!.photoUrls,
                                    index: i,
                                  })
                                }
                              >
                                <img
                                  src={src}
                                  alt={item.name + " venue photo " + (i + 1)}
                                  className="size-9 rounded-md object-cover"
                                />
                              </button>
                            ))}
                          </div>
                        )}
                      {item.report && (
                        <div className="arrival-note-line">
                          {item.report.type} × {item.report.quantity} ·{" "}
                          {item.filed?.resolutionStatus ??
                            "Waiting for checking"}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              <div className="sheet-proof-box">
                <div className="proof-head">
                  <span className="proof-title">Proof of {action}</span>
                  <span className="proof-count">
                    {active.completed || closed
                      ? `${active.photoCount} photo${
                          active.photoCount === 1 ? "" : "s"
                        }`
                      : `${active.photoCount} of 5`}
                  </span>
                </div>

                {!active.completed && canEdit && (
                  <p className="proof-sub">1–5 images required</p>
                )}

                {activeThumbUrls.length > 0 && (
                  <div
                    className={`arrival-photo-grid${
                      active.completed ? " is-arrived" : ""
                    }`}
                  >
                    {activeThumbUrls.map((src, idx) => (
                      <div
                        className="arrival-photo-thumb"
                        key={`${src}-${idx}`}
                      >
                        <button
                          type="button"
                          className="arrival-photo-open"
                          aria-label={`View proof photo ${idx + 1}`}
                          onClick={() =>
                            setViewer({
                              label: `${active.truck.id} proof of ${action}`,
                              photos: activeThumbUrls,
                              index: idx,
                            })
                          }
                        >
                          <img src={src} alt={`Proof ${idx + 1}`} />
                        </button>
                        {!active.completed && canEdit && (
                          <button
                            type="button"
                            className="arrival-photo-remove"
                            aria-label={`Remove photo ${idx + 1}`}
                            disabled={working}
                            onClick={() => {
                              setPhotosByTruck((prev) => ({
                                ...prev,
                                [active.truck.id]: (
                                  prev[active.truck.id] ?? []
                                ).filter((_, i) => i !== idx),
                              }))
                              setPhotoError("")
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {!active.completed && canEdit && (
                  <>
                    <input
                      ref={truckPhotoInput}
                      type="file"
                      accept="image/*"
                      multiple
                      className="sr-only"
                      disabled={working || active.photoCount >= 5}
                      onChange={(e) => {
                        handleTruckPhotoSelect(e.target.files)
                        e.target.value = ""
                      }}
                    />
                    <button
                      type="button"
                      className="add-photos-btn"
                      disabled={working || active.photoCount >= 5}
                      onClick={() => truckPhotoInput.current?.click()}
                    >
                      <Camera size={16} strokeWidth={2} aria-hidden="true" />
                      <span>Add photos</span>
                    </button>
                  </>
                )}

                {pullout && canEdit && !active.completed && (
                  <p className="proof-caption">
                    Time and location are recorded if available.
                  </p>
                )}
                {photoError && (
                  <p className="sheet-demo-note" role="alert">
                    {photoError}
                  </p>
                )}
              </div>

              {error && (
                <p className="sheet-demo-note" role="alert">
                  {error}
                </p>
              )}

              {closed ? null : active.completed ? (
                <button
                  type="button"
                  disabled
                  className="sheet-action-btn is-arrived"
                >
                  {pullout ? "Pull-out confirmed" : "Arrival confirmed"}
                </button>
              ) : canEdit ? (
                <button
                  type="button"
                  className="sheet-action-btn arrival-confirm-btn"
                  disabled={working || !active.ready}
                  onClick={confirmTruck}
                >
                  <span>
                    {saving
                      ? "Saving…"
                      : !active.allResolved
                        ? `Check ${active.assets.length - active.resolvedCount} remaining asset${
                            active.assets.length - active.resolvedCount === 1
                              ? ""
                              : "s"
                          }`
                        : active.photoCount < 1
                          ? "Add at least 1 proof photo"
                          : `Confirm truck ${action}`}
                  </span>
                  {(pullout || active.ready) && !saving && (
                    <ArrowRight size={17} aria-hidden="true" />
                  )}
                </button>
              ) : (
                <p className="sheet-demo-note">
                  Only the Event Lead can confirm truck {action}.
                </p>
              )}
            </>
          )}
        </div>
      </dialog>

      {/* Report an Item Bottom Sheet */}
      <dialog
        ref={reportDialog}
        className="arrival-report-dialog"
        aria-labelledby="gc-report-title"
        onCancel={(e) => {
          e.preventDefault()
          closeReport()
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeReport()
        }}
      >
        <div className="sheet-panel">
          <div className="sheet-grabber" aria-hidden="true" />
          <header className="sheet-header">
            <h2 className="sheet-title is-sans" id="gc-report-title">
              Report an item
            </h2>
            <button
              type="button"
              className="sheet-done-btn"
              disabled={submittingReport}
              onClick={closeReport}
            >
              Cancel
            </button>
          </header>

          {reportTarget && (
            <>
              <p className="report-item-name">
                {reportTarget.item.name} × {reportTarget.maxQty}
              </p>

              <div className="report-seg" role="group" aria-label="Report type">
                <button
                  type="button"
                  className="report-seg-btn"
                  aria-pressed={reportType === "Missing"}
                  onClick={() => {
                    setReportType("Missing")
                    setReportPhotoError("")
                  }}
                >
                  Missing
                </button>
                <button
                  type="button"
                  className="report-seg-btn"
                  aria-pressed={reportType === "Damaged"}
                  onClick={() => {
                    setReportType("Damaged")
                    setReportPhotoError("")
                  }}
                >
                  Damaged
                </button>
              </div>

              <div className="report-qty-row">
                <span className="report-label">Quantity</span>
                <div
                  className="qty-stepper"
                  role="group"
                  aria-label="Affected quantity"
                >
                  <button
                    type="button"
                    className="qty-btn"
                    aria-label="Decrease quantity"
                    disabled={reportQty <= 1}
                    onClick={() => setReportQty((q) => Math.max(1, q - 1))}
                  >
                    −
                  </button>
                  <span className="qty-val">{reportQty}</span>
                  <button
                    type="button"
                    className="qty-btn"
                    aria-label="Increase quantity"
                    disabled={reportQty >= reportTarget.maxQty}
                    onClick={() =>
                      setReportQty((q) => Math.min(reportTarget.maxQty, q + 1))
                    }
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="report-note-group">
                <div className="report-note-head">
                  <label className="report-label" htmlFor="gc-report-note">
                    Note
                  </label>
                  <span className="report-label-opt">Required</span>
                </div>
                <textarea
                  id="gc-report-note"
                  className={`report-textarea${
                    reportNoteError ? " is-invalid" : ""
                  }`}
                  placeholder={
                    pullout
                      ? "Add a note for the warehouse manager"
                      : "Add a note for Post-Event Pull-Out"
                  }
                  value={reportNote}
                  onChange={(e) => {
                    setReportNote(e.target.value)
                    if (reportNoteError) setReportNoteError(false)
                  }}
                />
                {reportNoteError && (
                  <span className="report-error" role="alert">
                    Please add a note before submitting.
                  </span>
                )}
              </div>

              {reportType === "Damaged" && (
                <div className="report-photos-group">
                  <div className="report-photos-head">
                    <span className="report-label">Photos</span>
                    <span className="report-label-opt">
                      {pullout ? "Required" : "Optional"} · {photoCount} of 3
                    </span>
                  </div>
                  {reportPreviews.length > 0 && (
                    <div className="report-photo-grid">
                      {reportPreviews.map((src, idx) => (
                        <div
                          className="arrival-photo-thumb"
                          key={`${src}-${idx}`}
                        >
                          <img src={src} alt={`Damage ${idx + 1}`} />
                          <button
                            type="button"
                            className="arrival-photo-remove"
                            aria-label={`Remove report photo ${idx + 1}`}
                            disabled={submittingReport}
                            onClick={() =>
                              idx < savedUrls.length
                                ? setSavedUrls((prev) =>
                                    prev.filter((_, i) => i !== idx),
                                  )
                                : setReportPhotos((prev) =>
                                    prev.filter(
                                      (_, i) => i !== idx - savedUrls.length,
                                    ),
                                  )
                            }
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <input
                    ref={reportPhotoInput}
                    type="file"
                    accept="image/*"
                    multiple
                    className="sr-only"
                    disabled={submittingReport || photoCount >= 3}
                    onChange={(e) => {
                      handleReportPhotoSelect(e.target.files)
                      e.target.value = ""
                    }}
                  />
                  <button
                    type="button"
                    className="report-add-photo-btn"
                    disabled={submittingReport || photoCount >= 3}
                    onClick={() => reportPhotoInput.current?.click()}
                  >
                    <Camera size={15} strokeWidth={2} aria-hidden="true" />
                    <span>Add photo</span>
                  </button>
                  {reportPhotoError && (
                    <span className="report-error" role="alert">
                      {reportPhotoError}
                    </span>
                  )}
                </div>
              )}

              {pullout && isOnsiteLead && (
                <p className="proof-caption">
                  Flags go to Warehouse when you confirm this truck.
                </p>
              )}
              <button
                type="button"
                className="sheet-action-btn"
                disabled={submittingReport}
                onClick={submitReport}
              >
                {submittingReport ? "Submitting…" : "Submit report"}
              </button>
            </>
          )}
        </div>
      </dialog>

      {viewer && (
        <ReferencePhotoViewer
          ariaLabel={viewer.label}
          photos={viewer.photos.map((url, i) => ({
            id: String(i),
            url,
            label: `${viewer.label} ${i + 1}`,
          }))}
          index={viewer.index}
          onIndexChange={(index) =>
            setViewer((prev) => (prev ? { ...prev, index } : null))
          }
          onClose={() => setViewer(null)}
        />
      )}
    </div>
  )
}
