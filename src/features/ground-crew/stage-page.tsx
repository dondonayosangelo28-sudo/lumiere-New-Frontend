import {
  ArrowRight,
  Boxes,
  ClipboardCheck,
  MapPin,
  type LucideIcon,
} from "lucide-react"
import type { OpsActor } from "../../operations/store"
import { onsiteStages, stageNames, type Stage } from "./events"
import type { CrewEntry } from "./workspace"
import TruckLoading from "./TruckLoading"
import TruckChecklist from "./TruckArrival"

export const stageIcons: Record<Stage, LucideIcon> = {
  loading: Boxes,
  arrival: MapPin,
  pullout: ClipboardCheck,
}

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
    locks: lockReasons,
    scope: { order },
  } = entry
  const trucks = (order.dispatchBatches ?? []).filter(
    (b) =>
      b.direction === "outbound" && !b.deletedAt && b.stage !== "Cancelled",
  )
  const steps = onsiteStages
  const isUnlocked = (target: Stage) => !lockReasons[target]
  const shared = { entry, actor, trucks, onBack, onStageChange, busy: false }

  return (
    <div className="workspace-grid">
      <div className="workspace-main">
        {stage === "loading" ? (
          <TruckLoading
            {...shared}
            onDeparted={() => onStageChange("arrival")}
          />
        ) : (
          <TruckChecklist {...shared} key={event.id + stage} phase={stage} />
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
  )
}
