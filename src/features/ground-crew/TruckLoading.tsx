import EventAssets from "./EventAssets"
import { useEffect, useRef, useState } from "react"
import {
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  CalendarDays,
  Check,
  ChevronLeft,
  MapPin,
  Clock3,
  Truck,
} from "lucide-react"
import {
  confirmOutboundDeparture,
  submitFinalLoadingChecklist,
  type DispatchBatchRecord,
  type OpsActor,
} from "../../operations/store"
import type { CrewEntry } from "./workspace"
import { notifyGroundCrewResult, useGroundCrewNotify } from "./feedback"
import { onsiteStages, stageNames, type Stage } from "./events"
import { captureLocation } from "./stage-record"
import { lockModalScroll } from "./modal-scroll"
import "./truck-loading.css"

type Props = {
  entry: CrewEntry
  actor: OpsActor
  trucks: DispatchBatchRecord[]
  busy: boolean
  onBack: () => void
  onStageChange: (stage: Stage) => void
  onDeparted: () => void
}

export default function TruckLoading({
  entry,
  actor,
  trucks,
  busy,
  onBack,
  onStageChange,
  onDeparted,
}: Props) {
  const {
    event,
    scope: { order, isOnsiteLead },
    items,
  } = entry
  const [selected, select] = useState("")
  const [marks, setMarks] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const dialog = useRef<HTMLDialogElement>(null)
  const notify = useGroundCrewNotify()
  const totals = new Map<string, number>()
  for (const truck of trucks)
    for (const item of truck.items) {
      totals.set(
        item.manifestLineId,
        (totals.get(item.manifestLineId) ?? 0) + item.plannedQty,
      )
    }
  const completePlan =
    trucks.length > 0 &&
    items.length > 0 &&
    totals.size === items.length &&
    items.every((line) => totals.get(line.lineId) === line.plannedQty)
  const rows = trucks.map((truck, index) => {
    const departed =
      !!truck.departedAt || !["Planned", "Loaded"].includes(truck.stage)
    const saved = departed || truck.stage === "Loaded" || !!truck.loadedAt
    const assets = truck.items.map((item) => {
      const key = JSON.stringify([
        truck.id,
        item.manifestLineId,
        item.plannedQty,
      ])
      const recorded =
        saved ||
        !!order.loadingChecklist ||
        items.some(
          (line) =>
            line.lineId === item.manifestLineId &&
            line.loadedQty >= line.plannedQty,
        )
      return { ...item, key, recorded, loaded: recorded || marks.has(key) }
    })
    const count = assets.filter((item) => item.loaded).length
    const ready = count > 0 && count === assets.length
    const status = departed
      ? "Dispatched"
      : saved && !order.loadingChecklist
        ? "Loaded"
        : ready
          ? "Ready"
          : count
            ? "Loading"
            : "Pending"
    return {
      truck,
      assets,
      count,
      ready,
      status,
      saved,
      departed,
      number: index + 1,
    }
  })
  const dispatched = rows.filter((row) => row.departed).length
  const active = rows.find((row) => row.truck.id === selected)
  const open = !!active
  const record = entry.stages.records.loading
  const canEdit =
    isOnsiteLead &&
    !entry.locks.loading &&
    !order.warehouseClosed &&
    completePlan
  const working = busy || saving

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

  function show(id: string) {
    if (working) return
    setError("")
    select(id)
  }

  async function submit() {
    if (!active || !canEdit || working || !active.ready || active.departed)
      return
    const { truck, assets } = active
    setSaving(true)
    setError("")
    try {
      const departing = !!order.loadingChecklist
      const result = departing
        ? await confirmOutboundDeparture(actor, event.id, {
            batchId: truck.id,
            vehiclePlate: truck.plateNumber || "Not recorded",
            driverName: truck.driverName || "Not recorded",
            notes: "",
          })
        : await submitFinalLoadingChecklist(
            actor,
            event.id,
            "",
            { location: await captureLocation() },
            truck.id,
            Object.fromEntries(
              assets.map((item) => [item.manifestLineId, item.plannedQty]),
            ),
          )
      if (
        !notifyGroundCrewResult(
          notify,
          result,
          truck.id + (departing ? " departure confirmed." : " loading saved."),
        )
      ) {
        setError(
          result.ok
            ? "Could not verify the save. Check browser storage."
            : result.error,
        )
        return
      }
      select("")
      if (departing && dispatched + 1 === trucks.length) onDeparted()
    } catch {
      setError("Could not save this truck. Try again.")
    } finally {
      setSaving(false)
    }
  }

  const total = rows.reduce((n, row) => n + row.assets.length, 0)
  const loaded = rows.reduce((n, row) => n + row.count, 0)
  const historicalDeparture =
    !trucks.length && !!entry.stages.dispatchConfirmedAt
  const allDeparted = trucks.length > 0 && dispatched === trucks.length
  const closed = Boolean(order.warehouseClosed)
  const departureRecorded =
    historicalDeparture ||
    allDeparted ||
    (!!entry.stages.records.loading?.completed && closed)
  const started = loaded > 0 || dispatched > 0
  const tally = loaded + " of " + total
  const waiting = trucks.length
    ? "Awaiting remaining truck assignments"
    : "Waiting for Warehouse to assign trucks"
  const summary = historicalDeparture
    ? "Departure confirmed"
    : allDeparted
      ? "All trucks dispatched"
      : !completePlan
        ? waiting
        : started
          ? "Loading in progress"
          : "Not yet submitted"
  const detail = departureRecorded
    ? "Venue Arrival unlocked"
    : !completePlan
      ? "Loading opens when all assets are assigned to trucks."
      : started
        ? tally +
          " assets loaded · " +
          dispatched +
          " of " +
          trucks.length +
          " dispatched"
        : "Mark all assets per truck to confirm departure"
  function badge(status: string) {
    const kind =
      status === "Dispatched"
        ? "dispatched"
        : status === "Pending"
          ? "pending"
          : "loading"
    return <span className={kind + "-badge"}>{status}</span>
  }
  function departureTime(value: string) {
    return new Date(value).toLocaleTimeString("en-US", {
      timeZone: "Asia/Manila",
      hour: "numeric",
      minute: "2-digit",
    })
  }

  return (
    <div className={closed ? "gc-dispatch gc-closed" : "gc-dispatch"}>
      <div className="app-screen">
        <header className="ios-navbar">
          <button type="button" className="ios-back-btn" onClick={onBack}>
            <ChevronLeft size={20} strokeWidth={2.4} />
            Back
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
                <span className="status-dot" />
                {event.status}
              </span>
            </div>
            <h1 className="event-title">{event.name}</h1>
            <div className="event-info-list">
              {event.onsite && (
                <div className="event-info-row">
                  <MapPin size={14} strokeWidth={1.8} />
                  <span>{event.venue}</span>
                </div>
              )}
              <div className="event-info-row">
                <CalendarDays size={14} strokeWidth={1.8} />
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
                stage === "loading"
                  ? departureRecorded
                  : entry.stages.records[stage]?.completed
              const lock = entry.locks[stage]
              return (
                <button
                  key={stage}
                  type="button"
                  className={done ? "step-item is-done" : "step-item"}
                  aria-current={stage === "loading" ? "step" : undefined}
                  title={lock ?? stageNames[stage]}
                  disabled={!!lock || busy}
                  onClick={() => onStageChange(stage)}
                  aria-label={
                    lock ? stageNames[stage] + " — " + lock : stageNames[stage]
                  }
                >
                  <span className="step-circle" aria-hidden="true">
                    {done ? <Check size={14} /> : index + 1}
                  </span>
                  <span className="step-label">{stageNames[stage]}</span>
                </button>
              )
            })}
          </section>
          {entry.locks.loading && (
            <p className="locked-note">{entry.locks.loading}</p>
          )}
          <section className="workflow-card">
            <div className="workflow-head">
              <div className="workflow-head-top">
                <div>
                  <div className="workflow-eyebrow">EVENT WORKFLOW</div>
                  <h2 className="workflow-title">Dispatch Loading</h2>
                </div>
                <div className="workflow-tally">
                  {trucks.length > 0 && (
                    <strong>
                      {dispatched} of {trucks.length} trucks
                    </strong>
                  )}
                  {completePlan && <span>{tally} loaded</span>}
                </div>
              </div>
              <p className="workflow-sub">
                Crew call {event.call || "not provided"} · Event {event.time}.{" "}
                {completePlan &&
                  !closed &&
                  !departureRecorded &&
                  (isOnsiteLead
                    ? "Tap a truck to mark its assets as loaded."
                    : "Assets are loaded by the Event Lead.")}
              </p>
            </div>
            <div className="truck-list" aria-label="Dispatch trucks">
              {rows.map(({ truck, number, count, assets, status }) => (
                <button
                  type="button"
                  className="truck-row"
                  key={truck.id}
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
                        {count} of {assets.length} loaded
                        {truck.departedAt &&
                          " · " + departureTime(truck.departedAt)}
                      </span>
                    </span>
                  </span>
                  <span className="truck-right">
                    {badge(status)}
                    <ChevronRight
                      className="truck-chevron"
                      size={16}
                      strokeWidth={2.2}
                    />
                  </span>
                </button>
              ))}
            </div>
            {closed && <EventAssets entry={entry} />}
          </section>
          <section className="saved-card" role="status">
            {departureRecorded ? (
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
                {closed
                  ? departureRecorded
                    ? "Dispatch Loading complete"
                    : "Event closed"
                  : summary}
              </span>
              <span className="saved-meta">
                {closed ? "Saved event record · Read-only" : detail}
              </span>
            </div>
          </section>
          {!closed && (
            <button
              type="button"
              className="sheet-action-btn arrival-link"
              disabled={working || !!entry.locks.arrival}
              title={entry.locks.arrival ?? undefined}
              onClick={() => onStageChange("arrival")}
            >
              Continue to Venue Arrival{" "}
              <ArrowRight size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      <dialog
        ref={dialog}
        aria-labelledby="gc-sheet-title"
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
                <h2 className="sheet-title" id="gc-sheet-title">
                  {active?.truck.id}
                </h2>
                {active && badge(active.status)}
              </div>
              {active && (
                <span className="sheet-sub">
                  Truck {active.number} ·{" "}
                  {active.truck.departedAt &&
                    "Dispatched " +
                      departureTime(active.truck.departedAt) +
                      " · "}
                  {active.count} of {active.assets.length} loaded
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
              <div className="asset-group">
                {active.assets.map((item) => (
                  <button
                    type="button"
                    className="asset-row"
                    key={item.key}
                    aria-pressed={item.loaded}
                    disabled={!canEdit || item.recorded || working}
                    onClick={() =>
                      setMarks((prev) => {
                        const next = new Set(prev)
                        if (next.has(item.key)) next.delete(item.key)
                        else next.add(item.key)
                        return next
                      })
                    }
                  >
                    <span className="asset-left">
                      {item.loaded ? (
                        <CheckCircle2 className="asset-check" size={18} />
                      ) : (
                        <span
                          className="asset-check-empty"
                          aria-hidden="true"
                        />
                      )}
                      <span className="asset-copy">
                        <span className="asset-name">
                          {item.name} × {item.plannedQty}
                        </span>
                      </span>
                    </span>
                    <span
                      className={
                        item.loaded
                          ? "asset-status"
                          : "asset-status is-unmarked"
                      }
                    >
                      {item.loaded ? "Loaded" : canEdit ? "Mark" : "Pending"}
                    </span>
                  </button>
                ))}
              </div>
              {error && (
                <p className="sheet-demo-note" role="alert">
                  {error}
                </p>
              )}
              {active.departed ? (
                <button type="button" disabled className="sheet-action-btn">
                  Truck dispatched
                </button>
              ) : !completePlan ? (
                <p className="sheet-demo-note">{waiting}</p>
              ) : (
                canEdit &&
                (active.saved && !record ? (
                  <p className="sheet-demo-note">
                    Loading saved. Finish loading the remaining trucks before
                    departure.
                  </p>
                ) : (
                  <button
                    type="button"
                    className="sheet-action-btn"
                    disabled={working || !active.ready}
                    onClick={submit}
                  >
                    {saving
                      ? "Saving…"
                      : !active.ready
                        ? "Mark " +
                          (active.assets.length - active.count) +
                          " remaining to dispatch"
                        : record
                          ? "Confirm truck departure"
                          : "Confirm truck loading"}
                  </button>
                ))
              )}
              {canEdit && !record && !active.saved && (
                <p className="sheet-demo-note">
                  Confirm loading to save this truck. Done keeps your marks on
                  this page only.
                </p>
              )}
            </>
          )}
        </div>
      </dialog>
    </div>
  )
}
