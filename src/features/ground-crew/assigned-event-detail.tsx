import { qualityInspectionEnabled } from "../../operations/quality-inspection"
import {
  Check,
  ChevronRight,
  ClipboardCheck,
  Lock,
  Package,
  ShieldCheck,
} from "lucide-react"
import { productionStatus, type HomeAsset } from "./home-production"
import { stageIcons } from "./stage-page"
import type { RowTone } from "./work-row"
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
  warehouseArrival?: {
    done: boolean
    onOpen: () => void
  }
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
  warehouseArrival,
}: EventDetailProps) {
  const assetNames = manifest

  return (
    <div className="assigned-event-details embedded-event-details gc-detail-sections">
      {event.production && (
        <section className="gc-section-block" aria-label="Production">
          <div className="gc-section-head">
            <div className="gc-section-title-group">
              <span className="gc-section-eyebrow">Production</span>
              {productionAttendanceStatus && (
                <span className="gc-section-sub">
                  Attendance · {productionAttendanceStatus}
                </span>
              )}
            </div>
          </div>
          {event.onsite && (
            <div
              className={
                event.productionApproved
                  ? "gc-approval-banner"
                  : "gc-approval-banner is-waiting"
              }
              role="status"
            >
              {event.productionApproved && (
                <ShieldCheck size={15} strokeWidth={2.2} aria-hidden="true" />
              )}
              <span>
                {event.productionApproved
                  ? "Approved by the Warehouse Operations Manager"
                  : "Waiting for warehouse approval"}
              </span>
            </div>
          )}
          <div className="gc-detail-card">
            {assets.map((asset) => {
              const productionStarts =
                !qualityInspectionEnabled && todayKey < asset.starts
                  ? shortDate(asset.starts)
                  : null
              const complete = asset.verified
              const pending = asset.canUpdate && needsUpdate(asset)
              const tone: RowTone = productionStarts
                ? "locked"
                : complete
                  ? "done"
                  : pending
                    ? "urgent"
                    : "open"
              const status = productionStarts
                ? "View only"
                : productionStatus(asset, pending)
              const detail = productionStarts
                ? `Starts ${productionStarts}`
                : `${asset.count} of ${asset.total}`
              return (
                <button
                  type="button"
                  className="gc-detail-row"
                  key={asset.id}
                  onClick={() => onOpenAsset(asset.id)}
                >
                  <span className="gc-row-left">
                    <span
                      className={
                        complete
                          ? "gc-row-icon is-done"
                          : tone === "locked"
                            ? "gc-row-icon"
                            : "gc-row-icon is-open"
                      }
                      aria-hidden="true"
                    >
                      {complete ? (
                        <Check size={17} strokeWidth={2.4} />
                      ) : (
                        <Package size={17} strokeWidth={1.9} />
                      )}
                    </span>
                    <span className="gc-row-copy">
                      <span className="gc-row-title">{asset.name}</span>
                      <span className="gc-row-sub">{detail}</span>
                    </span>
                  </span>
                  <span className="gc-row-right">
                    {complete ? (
                      <span className="gc-status-done-text">{status}</span>
                    ) : tone === "locked" ? (
                      <span className="gc-status-locked-text">
                        <Lock size={13} aria-hidden="true" />
                        {status}
                      </span>
                    ) : tone === "urgent" ? (
                      <span className="gc-status-urgent-pill">{status}</span>
                    ) : (
                      <span className="gc-status-open-pill">{status}</span>
                    )}
                    <ChevronRight
                      className="gc-row-chevron"
                      size={15}
                      strokeWidth={2.2}
                      aria-hidden="true"
                    />
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      )}
      {event.onsite && (
        <section className="gc-section-block" aria-label="Onsite">
          <div className="gc-section-head">
            <div className="gc-section-title-group">
              <span className="gc-section-eyebrow">Onsite</span>
              {onsiteAttendanceStatus && (
                <span className="gc-section-sub">
                  Attendance · {onsiteAttendanceStatus}
                </span>
              )}
            </div>
            {onsiteLead && <span className="gc-role-chip">Event Lead</span>}
          </div>
          <div className="gc-detail-card">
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
              const detail =
                lockReason ??
                `${checkedCount} of ${itemCount} ${
                  stage === "loading" ? "loaded" : "checked"
                }`
              const statusLabel = lockReason
                ? "Locked"
                : complete
                  ? "Done"
                  : event.status === "Closed"
                    ? "View"
                    : "Open"
              if (lockReason) {
                return (
                  <div
                    key={stage}
                    className="gc-detail-row is-locked"
                    aria-disabled="true"
                  >
                    <span className="gc-row-left">
                      <span className="gc-row-icon" aria-hidden="true">
                        <StageIcon size={17} strokeWidth={1.8} />
                      </span>
                      <span className="gc-row-copy">
                        <span className="gc-row-title">{stageNames[stage]}</span>
                        <span className="gc-row-sub">{detail}</span>
                      </span>
                    </span>
                    <span className="gc-row-right">
                      <span className="gc-status-locked-text">
                        <Lock size={13} aria-hidden="true" />
                        Locked
                      </span>
                    </span>
                  </div>
                )
              }
              return (
                <button
                  type="button"
                  key={stage}
                  className="gc-detail-row"
                  onClick={() => onOpenStage(stage)}
                >
                  <span className="gc-row-left">
                    <span
                      className={
                        complete ? "gc-row-icon is-done" : "gc-row-icon is-open"
                      }
                      aria-hidden="true"
                    >
                      {complete ? (
                        <Check size={17} strokeWidth={2.4} />
                      ) : (
                        <StageIcon size={17} strokeWidth={2} />
                      )}
                    </span>
                    <span className="gc-row-copy">
                      <span className="gc-row-title">{stageNames[stage]}</span>
                      <span className="gc-row-sub">{detail}</span>
                    </span>
                  </span>
                  <span className="gc-row-right">
                    {complete ? (
                      <span className="gc-status-done-text">{statusLabel}</span>
                    ) : (
                      <span className="gc-status-open-pill">{statusLabel}</span>
                    )}
                    <ChevronRight
                      className="gc-row-chevron"
                      size={15}
                      strokeWidth={2.2}
                      aria-hidden="true"
                    />
                  </span>
                </button>
              )
            })}
            {warehouseArrival && (
              <button
                type="button"
                className="gc-detail-row"
                onClick={warehouseArrival.onOpen}
              >
                <span className="gc-row-left">
                  <span
                    className={
                      warehouseArrival.done
                        ? "gc-row-icon is-done"
                        : "gc-row-icon is-open"
                    }
                    aria-hidden="true"
                  >
                    {warehouseArrival.done ? (
                      <Check size={17} strokeWidth={2.4} />
                    ) : (
                      <ClipboardCheck size={17} strokeWidth={1.9} />
                    )}
                  </span>
                  <span className="gc-row-copy">
                    <span className="gc-row-title">Warehouse Arrival</span>
                    <span className="gc-row-sub">
                      Verify returned assets and arrival photos
                    </span>
                  </span>
                </span>
                <span className="gc-row-right">
                  {warehouseArrival.done ? (
                    <span className="gc-status-done-text">Done</span>
                  ) : (
                    <span className="gc-status-open-pill">Open</span>
                  )}
                  <ChevronRight
                    className="gc-row-chevron"
                    size={15}
                    strokeWidth={2.2}
                    aria-hidden="true"
                  />
                </span>
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
