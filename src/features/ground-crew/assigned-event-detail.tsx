import { qualityInspectionEnabled } from "../../operations/quality-inspection"
import { Check, Package } from "lucide-react"
import { productionStatus, type HomeAsset } from "./home-production"
import { stageIcons } from "./stage-page"
import { WorkRow, type RowTone } from "./work-row"
import {
  onsiteStages,
  stageCheckedItems,
  stageChecklist,
  stageNames,
  type EventData,
  type Stage,
  type StageState,
} from "./events"
import { shortDate } from "./schedule-dates"

type EventDetailProps = {
  event: EventData
  todayKey: string
  lockReasons: Record<Stage, string | null>
  assets: HomeAsset[]
  manifest: string[]
  onsiteLead: boolean
  productionAttendanceStatus?: string
  onsiteAttendanceStatus?: string
  state: StageState
  needsUpdate: (asset: HomeAsset) => boolean
  onOpenAsset: (assetId: string) => void
  onOpenStage: (stage: Stage) => void
}

export function EventDetail({
  event,
  todayKey,
  lockReasons,
  assets,
  manifest,
  onsiteLead,
  productionAttendanceStatus,
  onsiteAttendanceStatus,
  state,
  needsUpdate,
  onOpenAsset,
  onOpenStage,
}: EventDetailProps) {
  const assetNames = manifest

  return (
    <div className="assigned-event-details embedded-event-details">
      {event.production && (
        <section className="home-event-group" aria-label="Production">
          <div className="eyebrow">PRODUCTION</div>
          {productionAttendanceStatus && (
            <p className="event-approval">
              Attendance · {productionAttendanceStatus}
            </p>
          )}
          {event.onsite && (
            <p
              className="event-approval"
              data-approved={event.productionApproved}
            >
              {event.productionApproved
                ? "Approved by the Warehouse Operations Manager"
                : "Waiting for warehouse approval"}
            </p>
          )}
          <div className="flat-card">
            {assets.map((asset) => {
              const productionStarts =
                !qualityInspectionEnabled && todayKey < asset.starts ? shortDate(asset.starts) : null
              const complete = asset.verified
              const pending = asset.canUpdate && needsUpdate(asset)
              const tone: RowTone = productionStarts
                ? "locked"
                : complete
                  ? "done"
                  : pending
                    ? "urgent"
                    : "open"
              const status = productionStarts ? "View only" : productionStatus(asset, pending)
              const detail = productionStarts
                ? `Starts ${productionStarts}`
                : `${asset.count} of ${asset.total}`
              return (
                <WorkRow
                  key={asset.id}
                  icon={complete ? <Check size={18} /> : <Package size={18} />}
                  title={asset.name}
                  detail={detail}
                  status={status}
                  tone={tone}
                  onOpen={() => onOpenAsset(asset.id)}
                />
              )
            })}
          </div>
        </section>
      )}
      {event.onsite && (
        <section className="home-event-group" aria-label="Onsite">
          <div className="flex items-center justify-between gap-3">
            <div className="eyebrow">ONSITE</div>
            {onsiteLead && <span className="stage-badge">Event Lead</span>}
          </div>
          {onsiteAttendanceStatus && (
            <p className="event-approval">
              Attendance · {onsiteAttendanceStatus}
            </p>
          )}
          <div className="flat-card">
            {onsiteStages.map((stage) => {
              const StageIcon = stageIcons[stage]
              const lockReason = lockReasons[stage]
              const complete = state.records[stage]?.completed === true
              const itemCount = stageChecklist(stage, assetNames).length
              const checkedCount = stageCheckedItems(
                stage,
                assetNames,
                state,
              ).length
              return (
                <WorkRow
                  key={stage}
                  icon={
                    complete ? <Check size={18} /> : <StageIcon size={18} />
                  }
                  title={stageNames[stage]}
                  detail={
                    lockReason ??
                    `${checkedCount} of ${itemCount} ${stage === "loading" ? "loaded" : "checked"
                    }`
                  }
                  status={lockReason ? "Locked" : complete ? "Done" : event.status === "Closed" ? "View" : "Open"}
                  tone={lockReason ? "locked" : complete ? "done" : "open"}
                  disabled={!!lockReason}
                  onOpen={() => onOpenStage(stage)}
                />
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
