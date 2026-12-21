import { useEffect, useRef, useState } from "react"
import { ArrowLeft, Camera, Check, History, Minus, Plus } from "lucide-react"
import {
  ProductionDisclosure,
  productionStatus,
  type HomeAsset,
  type ProductionStore,
} from "./home-production"
import { ReferencePhotos, maxReferencePhotos } from "./reference-photos"
import type { EventData } from "./events"
import { formatActivityTime } from "./schedule-dates"

type AssetPageProps = {
  asset: HomeAsset
  event: EventData
  production: ProductionStore
  canUpdate: boolean
  startsLabel?: string
  backLabel: string
  onBack: () => void
}

export function AssetPage({
  asset,
  event,
  production,
  canUpdate,
  startsLabel,
  backLabel,
  onBack,
}: AssetPageProps) {
  const [count, setCount] = useState(asset.count)
  const [photosOpen, setPhotosOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [saved, setSaved] = useState(false)
  const savedTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(savedTimer.current), [])
  useEffect(() => {
    setCount((prev) => Math.min(asset.total, Math.max(asset.count, prev)))
  }, [asset.count, asset.total])

  const percentage = Math.round((asset.count / asset.total) * 100)
  const complete = asset.count === asset.total
  const needsUpdate = canUpdate && production.needsUpdate(asset)
  const status = complete
    ? { label: productionStatus(asset, false), tone: asset.verified ? "done" : "open" }
    : needsUpdate
      ? { label: "Update needed", tone: "urgent" }
      : { label: "In progress", tone: "open" }
  const photos = (asset.referencePhotos ?? []).slice(0, maxReferencePhotos)
  const showUpdate = canUpdate && !complete && !startsLabel
  const countError = !Number.isInteger(count)
    ? "Enter a whole number."
    : count < asset.count
      ? `Enter ${asset.count} or more.`
      : count > asset.total
        ? `Enter ${asset.total} or fewer.`
        : null
  const countErrorId = `asset-count-${asset.id}-error`
  const canDecrement = count > asset.count
  const canIncrement = count < asset.total

  function submit(formEvent: React.FormEvent<HTMLFormElement>) {
    formEvent.preventDefault()
    if (!showUpdate || countError) return
    if (!production.saveAsset(asset.id, count)) return
    setSaved(true)
    window.clearTimeout(savedTimer.current)
    savedTimer.current = window.setTimeout(() => setSaved(false), 2600)
  }

  return (
    <section className="asset-page" aria-labelledby="asset-page-title">
      <button
        type="button"
        className="back-link asset-page-back"
        onClick={onBack}
      >
        <ArrowLeft size={16} aria-hidden="true" /> {backLabel}
      </button>
      <header className="asset-page-header">
        <div className="eyebrow">{event.type}</div>
        <h1 id="asset-page-title">{asset.name}</h1>
        <p>
          {event.name}
          {event.onsite && ` · ${event.venue}`}
        </p>
        {event.production && event.onsite && (
          <p
            className="event-approval"
            data-approved={event.productionApproved}
          >
            {event.productionApproved
              ? "Approved by the Warehouse Operations Manager"
              : "Waiting for warehouse approval"}
          </p>
        )}
      </header>
      <div className="asset-page-progress">
        <div className="production-asset-progress">
          <span>
            {asset.count} of {asset.total} · {percentage}%
          </span>
          <span className="asset-page-status" data-tone={status.tone}>
            {status.label}
          </span>
        </div>
        <div className="progress-line" aria-hidden="true">
          <span style={{ width: `${percentage}%` }} />
        </div>
      </div>
      {startsLabel && (
        <p className="asset-page-note">Starts {startsLabel} · view only</p>
      )}
      {showUpdate && (
        <form className="home-count-form" onSubmit={submit} noValidate>
          <div className="home-count-field">
            <span className="field-label" id={`asset-count-${asset.id}-label`}>
              Cumulative count
            </span>
            <div
              role="group"
              aria-labelledby={`asset-count-${asset.id}-label`}
              aria-describedby={countError ? countErrorId : undefined}
              className="flex h-12 w-full items-center justify-between rounded-xl border border-line bg-field p-1"
            >
              <button
                type="button"
                aria-label={`Decrease cumulative count for ${asset.name}`}
                disabled={!canDecrement}
                onClick={() => setCount((prev) => Math.max(asset.count, prev - 1))}
                className="grid size-10 shrink-0 place-items-center rounded-lg border border-line bg-elev text-foreground transition-colors hover:bg-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Minus size={18} aria-hidden="true" />
              </button>
              <span
                aria-live="polite"
                className="min-w-0 flex-1 text-center text-[16px] font-semibold tabular-nums text-foreground"
              >
                {count}
              </span>
              <button
                type="button"
                aria-label={`Increase cumulative count for ${asset.name}`}
                disabled={!canIncrement}
                onClick={() => setCount((prev) => Math.min(asset.total, prev + 1))}
                className="grid size-10 shrink-0 place-items-center rounded-lg border border-line bg-elev text-foreground transition-colors hover:bg-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Plus size={18} aria-hidden="true" />
              </button>
            </div>
            <small>
              Current {asset.count} of {asset.total}
            </small>
            {countError && (
              <small
                id={countErrorId}
                className="home-count-error"
                role="alert"
              >
                {countError}
              </small>
            )}
          </div>
          <button
            type="submit"
            className="primary-button"
            disabled={!!countError}
          >
            Save
          </button>
        </form>
      )}
      <span className="home-saved" role="status">
        {saved && (
          <>
            <Check size={15} aria-hidden="true" /> Saved
          </>
        )}
      </span>
      <div className="production-disclosures">
        {photos.length > 0 && (
          <ProductionDisclosure
            id={`asset-photos-${asset.id}`}
            icon={<Camera size={14} aria-hidden="true" />}
            label="Reference photos"
            count={photos.length}
            open={photosOpen}
            onToggle={() => setPhotosOpen(!photosOpen)}
          >
            <ReferencePhotos assetName={asset.name} photos={photos} />
          </ProductionDisclosure>
        )}
        <ProductionDisclosure
          id={`asset-history-${asset.id}`}
          icon={<History size={14} aria-hidden="true" />}
          label="History"
          count={asset.history.length}
          open={historyOpen}
          onToggle={() => setHistoryOpen(!historyOpen)}
        >
          <div
            className="production-history"
            aria-label={`${asset.name} history`}
          >
            {asset.history.map((entry, index) => (
              <div
                className="production-history-row"
                key={`${entry.at}-${index}`}
              >
                <span className="production-history-count">
                  {entry.count} of {asset.total}
                  <span className="production-history-change">
                    +{entry.change}
                  </span>
                </span>
                <time className="production-history-time">
                  {formatActivityTime(entry.at, new Date())}
                </time>
              </div>
            ))}
          </div>
        </ProductionDisclosure>
      </div>
    </section>
  )
}
