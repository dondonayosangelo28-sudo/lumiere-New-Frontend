import { notifyGroundCrewResult, useGroundCrewNotify } from "./feedback"
import { useEffect, useRef, useState } from "react"
import {
  ArrowLeft,
  ArrowRight,
  Boxes,
  Check,
  CheckCircle2,
  CircleHelp,
  ClipboardCheck,
  MapPin,
  type LucideIcon,
} from "lucide-react"
import { ProofUpload } from "./proof-upload"
import { ReportedItems, type CrewReport } from "./reported-items"
import {
  onsiteStages,
  stageCheckedItems,
  stageChecklist,
  stageNames,
  type Stage,
  type StageState,
} from "./events"
import {
  captureLocation,
  describeLocation,
  formatSavedAt,
  type StageRecord,
} from "./stage-record"

export const stageIcons: Record<Stage, LucideIcon> = {
  loading: Boxes,
  arrival: MapPin,
  pullout: ClipboardCheck,
}

import {
  getPostEventPullOutReadiness,
  readOperationsStore,
  confirmOutboundDeparture,
  confirmPostEventPullOut,
  submitArrivalCheckpoint,
  submitFieldIncidentReport,
  submitFinalLoadingChecklist,
  updateManifestLoadedQuantity,
  type OpsActor,
} from "../../operations/store"
import { compressImageToDataUrl } from "./ground-crew-model"
import type { CrewEntry } from "./workspace"

export function StagePage({
  entry,
  actor,
  stage,
  onBack,
  onStageChange,
}: {
  entry: CrewEntry
  actor: OpsActor
  stage: Stage
  onBack: () => void
  onStageChange: (stage: Stage) => void
}) {
  const {
    event,
    names: assetNames,
    locks: lockReasons,
    scope: { order, isOnsiteLead: isEventLead },
  } = entry
  const backLabel = "Back"
  const notify = useGroundCrewNotify()
  const reportItems = entry.items.map((i) => ({
    name: i.label,
    quantity: i.plannedQty,
  }))
  const [checks, setChecks] = useState<string[] | null>(null)
  const [proofFiles, setProof] = useState<File[]>([])
  const [capturing, setCapturing] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const saveLock = useRef(false)
  const dispatchLock = useRef(false)
  const advanceTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(advanceTimer.current), [])
  const state: StageState = {
    ...entry.stages,
    checked: {
      ...entry.stages.checked,
      [stage]: entry.stages.records[stage]?.completed
        ? entry.stages.checked[stage]
        : (checks ?? entry.stages.checked[stage]),
    },
  }
  const saved =
    stage === "arrival" ? order.venueArrival : order.postEventPullOut
  const savedPhotos =
    saved?.photoUrls ?? (saved?.photoUrl ? [saved.photoUrl] : [])
  const steps = onsiteStages

  const proofStage: "arrival" | "pullout" =
    stage === "pullout" ? "pullout" : "arrival"
  const items = stageChecklist(stage, assetNames)
  const stageReports =
    stage === "loading"
      ? []
      : state.reports.filter(
        (report) =>
          report.stage === proofStage && items.includes(report.item),
      )
  const reportedItems = new Set(stageReports.map((report) => report.item))
  const checked = stageCheckedItems(stage, assetNames, state)
  const record = state.records[stage]
  const finished = record?.completed === true

  const isUnlocked = (target: Stage) => !lockReasons[target] && !capturing
  function toggleCheck(item: string) {
    setChecks(previous => {
      const list = previous ?? entry.stages.checked[stage]
      return list.includes(item) ? list.filter(x => x !== item) : [...list, item]
    })
  }
  async function submitReport(reports: CrewReport[], photos: File[]) {
    const r = reports[reports.length - 1]
    const line = entry.items.find((i) => i.label === r.item)
    if (!line || finished || lockReasons[stage]) return false
    try {
      const photoUrls = await Promise.all(
        photos.map((f) => compressImageToDataUrl(f)),
      )
      const result = submitFieldIncidentReport(actor, {
        eventId: event.id,
        reportType: r.type === "Damaged" ? "Damage" : "Missing",
        checkpoint: stage === "arrival" ? "Venue Arrival" : "Event Hours",
        itemCode: line.code,
        itemName: line.name,
        quantity: Number(r.quantity),
        description: r.note || r.type + " · " + stageNames[stage],
        photoUrl: photoUrls[0] ?? "",
        photoUrls,
      })
      return notifyGroundCrewResult(notify, result, "Reported to Warehouse.")
    } catch {
      notify("Invalid report photo.")
      return false
    }
  }
  async function saveStage() {
    if (
      !isEventLead ||
      finished ||
      lockReasons[stage] ||
      saveLock.current ||
      !items.length
    )
      return
    if (
      stage !== "loading" &&
      (!proofFiles.length || checked.length !== items.length)
    )
      return
    setCapturing(true)
    saveLock.current = true
    try {
      const [location, photoUrls] = await Promise.all([
        captureLocation(),
        Promise.all(proofFiles.map((f) => compressImageToDataUrl(f))),
      ])
      if (stage === "loading") {
        for (const line of entry.items) {
          const qty = checked.includes(line.label) ? line.plannedQty : 0
          if (
            qty !== line.loadedQty &&
            !notifyGroundCrewResult(
              notify,
              updateManifestLoadedQuantity(event.id, line.sourceId, qty),
              "",
            )
          )
            return
        }
        if (
          checked.length === items.length &&
          !notifyGroundCrewResult(
            notify,
            submitFinalLoadingChecklist(actor, event.id, "", { location }),
            "",
          )
        )
          return
      } else {
        const evidence = {
          photoUrl: photoUrls[0],
          photoUrls,
          location,
          notes: "",
        }
        const result =
          stage === "arrival"
            ? submitArrivalCheckpoint(actor, {
              eventId: event.id,
              checkpoint: "Venue Arrival",
              ...evidence,
            })
            : confirmPostEventPullOut(actor, event.id, evidence)
        if (!notifyGroundCrewResult(notify, result, "")) return
      }
      setJustSaved(true)
      advanceTimer.current = window.setTimeout(() => {
        setJustSaved(false)
        const current = readOperationsStore().orderRequests.find(
          (o) => o.eventId === event.id,
        )
        if (
          stage === "arrival" &&
          current &&
          getPostEventPullOutReadiness(current).canConfirmPullOut
        )
          onStageChange("pullout")
      }, 2600)
    } catch {
      notify("Could not save checkpoint. Check the photos and try again.")
    } finally {
      setCapturing(false)
      saveLock.current = false
    }
  }
  function confirmDispatch() {
    if (!isEventLead || !finished || dispatchLock.current) return
    dispatchLock.current = true
    const truck = order.dispatchBatches?.find(
      (b) =>
        b.direction === "outbound" && !b.deletedAt && b.stage !== "Cancelled",
    )
    const result = confirmOutboundDeparture(actor, event.id, {
      vehiclePlate: truck?.plateNumber || "Not recorded",
      driverName: truck?.driverName || "Not recorded",
      notes: "",
    })
    if (!notifyGroundCrewResult(notify, result, "Truck departure confirmed."))
      dispatchLock.current = false
    else onStageChange("arrival")
  }
  const showSaveButton = !finished || justSaved
  return (
    <>
      <button type="button" className="back-link" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden="true" /> {backLabel}
      </button>
      <div className="workspace-header">
        <div>
          <div className="eyebrow">{event.type}</div>
          <h1>{event.name}</h1>
          {event.onsite && (
            <p>
              <MapPin size={15} aria-hidden="true" /> {event.venue}
            </p>
          )}
          <p>
            {event.date}
            {event.onsite && ` · ${event.time}`}
          </p>
        </div>
        <span className="status-pill">
          <span className="live-dot" /> {event.status}
        </span>
      </div>
      <div className="stage-progress">
        <div className="stage-track">
          {steps.map((item, index) => (
            <button
              type="button"
              key={item}
              aria-label={`${stageNames[item]}${lockReasons[item] ? ` — ${lockReasons[item]}` : ""
                }`}
              title={
                lockReasons[item]
                  ? `${stageNames[item]} — ${lockReasons[item]}`
                  : stageNames[item]
              }
              disabled={!isUnlocked(item)}
              className={`${state.records[item]?.completed ? "complete" : ""} ${stage === item ? "current" : ""
                }`}
              onClick={() => onStageChange(item)}
            >
              <span className="stage-circle">
                {state.records[item]?.completed ? (
                  <Check size={12} />
                ) : (
                  index + 1
                )}
              </span>
              <span className="stage-name">{stageNames[item]}</span>
            </button>
          ))}
        </div>
        {lockReasons[stage] && (
          <p className="locked-note">{lockReasons[stage]}</p>
        )}
      </div>
      <div className="workspace-grid">
        <div className="workspace-main">
          {stage === "loading" && (
            <section className="panel-card workflow-panel">
              <div className="panel-head">
                <div>
                  <div className="eyebrow">EVENT WORKFLOW</div>
                  <h2>Dispatch Loading</h2>
                </div>
                <span className="stage-count">
                  {checked.length} of {items.length} loaded
                </span>
              </div>
              <p className="form-intro">
                Crew call {event.call || "not provided"} · Event {event.time}.{" "}
                {isEventLead
                  ? "Mark each asset as loaded."
                  : "Assets are loaded by the Event Lead."}
              </p>
              {items.length === 0 && (
                <p className="form-intro">
                  No assets are assigned to this event.
                </p>
              )}
              {isEventLead ? (
                items.map((item) => (
                  <LoadingAssetRow
                    key={item}
                    title={item}
                    checked={checked.includes(item)}
                    editable={
                      !capturing &&
                      !finished &&
                      !lockReasons[stage]
                    }
                    onToggle={() => toggleCheck(item)}
                  />
                ))
              ) : (
                <ul
                  className="loading-status-list"
                  aria-label="Dispatch loading status"
                >
                  {items.map((item) => {
                    const loaded = checked.includes(item)
                    return (
                      <li className="loading-status-row" key={item}>
                        <span
                          className={`loading-status-dot ${loaded ? "is-loaded" : ""}`}
                          aria-hidden="true"
                        />
                        <span className="loading-status-name">{item}</span>
                        <span
                          className={`stage-row-status ${loaded ? "is-complete" : ""}`}
                        >
                          {loaded ? "Loaded" : "Not loaded"}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
              {!isEventLead && !finished && (
                <div className="notice loading-waiting-notice" role="status">
                  <CircleHelp size={17} />
                  <p>Waiting for the Event Lead to complete loading</p>
                </div>
              )}
              {isEventLead && !lockReasons[stage] && showSaveButton && (
                <>
                  <p className="locked-note">
                    Time and location are recorded if available.
                  </p>
                  {capturing && (
                    <p className="locked-note" role="status">
                      Capturing time and location…
                    </p>
                  )}
                  <button
                    type="button"
                    className="primary-button"
                    disabled={capturing || justSaved}
                    onClick={saveStage}
                  >
                    {justSaved ? (
                      <>
                        <Check size={14} /> Saved
                      </>
                    ) : (
                      "Save progress"
                    )}
                  </button>
                </>
              )}
              {record && <SavedRecordNotice record={record} />}
              {stage === "loading" &&
                isEventLead &&
                record?.completed &&
                !state.dispatchConfirmedAt && (
                  <section
                    className="notice dispatch-confirmation"
                    aria-label="Truck dispatch confirmation"
                  >
                    <CircleHelp size={17} aria-hidden="true" />
                    <div>
                      <b>Truck ready to dispatch</b>
                      <p>Confirm the truck has left to unlock Venue Arrival.</p>
                      <button
                        type="button"
                        className="primary-button"
                        onClick={confirmDispatch}
                      >
                        Confirm truck dispatch{" "}
                        <ArrowRight size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </section>
                )}
              {stage === "loading" && state.dispatchConfirmedAt && (
                <div className="notice" role="status">
                  <CheckCircle2 size={17} aria-hidden="true" />
                  <div>
                    <b>Truck departure confirmed</b>
                    <p>{formatSavedAt(state.dispatchConfirmedAt)}</p>
                  </div>
                </div>
              )}
            </section>
          )}
          {stage !== "loading" && (
            <>
              <section className="panel-card workflow-panel">
                <div className="panel-head">
                  <div>
                    <div className="eyebrow">
                      {stage === "arrival"
                        ? "VENUE CHECK-IN"
                        : "POST-EVENT PULL-OUT"}
                    </div>
                    <h2>{stageNames[stage]}</h2>
                  </div>
                  <span className="stage-badge">
                    {checked.length} of {items.length} checked
                  </span>
                </div>
                <p className="form-intro">
                  Crew call {event.call || "not provided"} · Event {event.time}.{" "}
                  {isEventLead
                    ? "Check each asset and add 1 to 5 proof images."
                    : "Report issues below. Your Event Lead confirms this step."}
                </p>
                {items.map((item) => (
                  <ChecklistRow
                    key={item}
                    title={item}
                    checked={checked.includes(item)}
                    reported={reportedItems.has(item)}
                    reports={stageReports.filter(
                      (report) => report.item === item,
                    )}
                    reportStage={proofStage}
                    reportItem={
                      reportItems.find(
                        (reportItem) => reportItem.name === item,
                      ) ?? { name: item, quantity: 1 }
                    }
                    allReports={state.reports}
                    setReports={submitReport}
                    readOnly={finished || capturing || !!lockReasons[stage]}
                    canCheck={isEventLead}
                    onToggle={() => toggleCheck(item)}
                  />
                ))}
                {finished ? (
                  <div className="flex gap-2 flex-wrap">
                    {savedPhotos.map((src, i) => (
                      <img
                        className="size-20 rounded-lg object-cover"
                        key={i}
                        src={src}
                        alt={"Submitted proof " + (i + 1)}
                      />
                    ))}
                  </div>
                ) : (
                  isEventLead && (
                    <ProofUpload
                      id={"proof-" + stage}
                      title={
                        stage === "arrival"
                          ? "Proof of arrival"
                          : "Proof of pull-out"
                      }
                      files={proofFiles}
                      disabled={capturing || !!lockReasons[stage]}
                      onChange={setProof}
                      compact
                      dynamicCounter
                      className="compact-proof-upload"
                      hint="Time and location are recorded if available."
                    />
                  )
                )}
                {isEventLead && !lockReasons[stage] && showSaveButton && (
                  <>
                    {capturing && (
                      <p className="locked-note" role="status">
                        Capturing time and location…
                      </p>
                    )}
                    <button
                      type="button"
                      className="primary-button"
                      disabled={
                        capturing ||
                        justSaved ||
                        checked.length !== items.length ||
                        proofFiles.length < 1
                      }
                      onClick={saveStage}
                    >
                      {justSaved ? (
                        <>
                          <Check size={14} /> Saved
                        </>
                      ) : stage === "arrival" ? (
                        <>
                          Submit venue arrival <ArrowRight size={16} />
                        </>
                      ) : (
                        <>
                          Finish Post-Event Pull-Out <ArrowRight size={16} />
                        </>
                      )}
                    </button>
                  </>
                )}
                {stage === "pullout" && finished && (
                  <div className="notice">
                    <CheckCircle2 size={17} />
                    <div>
                      <b>Post-event pull-out submitted</b>
                    </div>
                  </div>
                )}
                {record && <SavedRecordNotice record={record} />}
              </section>
            </>
          )}
        </div>
        <aside className="workspace-aside">
          <section className="aside-card">
            <div className="eyebrow">EVENT PROGRESS</div>
            <div className="aside-progress">
              <strong>{event.progress}%</strong>
              <span>Field work complete</span>
            </div>
            <div className="progress-line">
              <span style={{ width: `${event.progress}%` }} />
            </div>
            {stage !== steps[0] && (
              <button
                type="button"
                className="aside-link"
                disabled={!isUnlocked(steps[0])}
                onClick={() => onStageChange(steps[0])}
              >
                View assignment <ArrowRight size={14} />
              </button>
            )}
          </section>
          <section className="aside-card">
            <div className="eyebrow">WORKFLOW</div>
            <div className="aside-title">
              <b>Event stages</b>
              <span className="live-dot" />
            </div>
            {steps.map((item) => (
              <button
                type="button"
                key={item}
                className="aside-link workflow-stage-link"
                disabled={!isUnlocked(item)}
                onClick={() => onStageChange(item)}
              >
                <span>
                  {stageNames[item]}
                  {lockReasons[item] && <small>{lockReasons[item]}</small>}
                </span>
                <ArrowRight size={14} />
              </button>
            ))}
          </section>
        </aside>
      </div>
    </>
  )
}

function SavedRecordNotice({ record }: { record: StageRecord }) {
  return (
    <div className="notice">
      <CheckCircle2 size={17} />
      <div>
        <b>Saved record</b>
        <p>
          {formatSavedAt(record.savedAt)} · {describeLocation(record.location)}
        </p>
      </div>
    </div>
  )
}

function LoadingAssetRow({
  title,
  checked,
  editable,
  onToggle,
}: {
  title: string
  checked: boolean
  editable: boolean
  onToggle: () => void
}) {
  return editable ? (
    <label className="setup-task">
      <input
        className="checklist-checkbox"
        type="checkbox"
        checked={checked}
        onChange={onToggle}
      />
      <span>
        <b>{title}</b>
      </span>
      <span className={`stage-row-status ${checked ? "is-complete" : ""}`}>
        {checked ? "Loaded" : "Not loaded"}
      </span>
    </label>
  ) : (
    <div
      className="setup-task"
      aria-label={`${title}: ${checked ? "Loaded" : "Not loaded"}`}
    >
      <span
        className={`loading-indicator ${checked ? "is-loaded" : ""}`}
        aria-hidden="true"
      >
        {checked && <Check size={12} />}
      </span>
      <span>
        <b>{title}</b>
      </span>
      <span className={`stage-row-status ${checked ? "is-complete" : ""}`}>
        {checked ? "Loaded" : "Not loaded"}
      </span>
    </div>
  )
}

function ChecklistRow({
  title,
  checked,
  reported,
  reports,
  reportStage,
  reportItem,
  allReports,
  setReports,
  onToggle,
  canCheck,
  readOnly = false,
}: {
  title: string
  checked: boolean
  reported: boolean
  reports: CrewReport[]
  reportStage: "arrival" | "pullout"
  reportItem: { name: string; quantity: number }
  allReports: CrewReport[]
  canCheck: boolean
  setReports: (reports: CrewReport[], photos: File[]) => Promise<boolean>
  onToggle: () => void
  readOnly?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const visibleReports = expanded ? reports : reports.slice(0, 2)
  return (
    <div className="setup-task checklist-row">
      <div className="checklist-row-main">
        <label className="checklist-item-label">
          <input
            className="checklist-checkbox"
            type="checkbox"
            checked={checked}
            disabled={!canCheck || readOnly || reported}
            onChange={onToggle}
          />
          <span className="checklist-item-copy">
            <b>{title}</b>
          </span>
        </label>
        <div className="checklist-row-actions">
          <ReportedItems
            stage={reportStage}
            item={reportItem}
            reports={allReports}
            setReports={setReports}
            disabled={readOnly}
          />
          <span
            className={`stage-row-status ${reported ? "is-reported" : checked ? "is-complete" : ""
              }`}
          >
            {reported ? "Issue reported" : checked ? "Checked" : "Not checked"}
          </span>
        </div>
      </div>
      {reports.length > 0 && (
        <div className="asset-report-list">
          {visibleReports.map((report) => (
            <span className="asset-report-entry" key={report.id}>
              <span>
                <span>
                  {report.type} × {report.quantity}
                </span>
                <span
                  className={`report-verdict ${report.status === "Validated"
                    ? "is-validated"
                    : report.status === "Rejected"
                      ? "is-rejected"
                      : ""
                    }`}
                >
                  {report.status}
                </span>
              </span>
              {report.status === "Rejected" && report.managerNote && (
                <span className="manager-note">{report.managerNote}</span>
              )}
            </span>
          ))}
          {reports.length > 2 && (
            <button
              type="button"
              className="report-expand-button"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? "Show less" : `+ ${reports.length - 2} more`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
