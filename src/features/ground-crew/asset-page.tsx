import { useEffect, useRef, useState } from "react"
import { ArrowLeft, Camera, Check, History, Minus, Plus, ShieldCheck } from "lucide-react"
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
  statusText?: string
  backLabel: string
  onBack: () => void
}

export function AssetPage({
  asset,
  event,
  production,
  canUpdate,
  startsLabel,
  statusText,
  backLabel,
  onBack,
}: AssetPageProps) {
  const [countInput, setCountInput] = useState(() => String(asset.count))
  const [photosOpen, setPhotosOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [saved, setSaved] = useState(false)
  const savedTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(savedTimer.current), [])
  useEffect(() => {
    setCountInput((prev) => {
      const trimmed = prev.trim()
      if (!/^\d+$/.test(trimmed)) return String(asset.count)
      const clamped = Math.min(asset.total, Math.max(asset.count, Number(trimmed)))
      return String(clamped)
    })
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
  const trimmedCount = countInput.trim()
  const count = /^\d+$/.test(trimmedCount) ? Number(trimmedCount) : Number.NaN
  const countError = !Number.isInteger(count)
    ? "Enter a whole number."
    : count < asset.count
      ? `Enter ${asset.count} or more.`
      : count > asset.total
        ? `Enter ${asset.total} or fewer.`
        : null
  const countErrorId = `asset-count-${asset.id}-error`
  const canDecrement = Number.isInteger(count) ? count > asset.count : false
  const canIncrement = Number.isInteger(count) ? count < asset.total : asset.count < asset.total

  function stepCount(delta: 1 | -1) {
    const base = Number.isInteger(count)
      ? count
      : delta > 0
        ? asset.count - 1
        : asset.count + 1
    const next = Math.min(asset.total, Math.max(asset.count, base + delta))
    setCountInput(String(next))
  }

  async function submit(formEvent: React.FormEvent<HTMLFormElement>) {
    formEvent.preventDefault()
    if (!showUpdate || countError) return
    if (!(await production.saveAsset(asset.id, count))) return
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
            {event.productionApproved && (
              <ShieldCheck size={15} className="hidden-desktop-icon shrink-0 lg:hidden" aria-hidden="true" />
            )}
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
        {statusText === "Ready to Load" && (
          <div className="gc-ready-row lg:hidden">
            <span className="gc-ready-dot" aria-hidden="true" />
            <span>{statusText}</span>
          </div>
        )}
      </div>
      {startsLabel && (
        <p className="asset-page-note">Starts {startsLabel} · view only</p>
      )}
      {showUpdate && (
        <form className="home-count-form" onSubmit={submit} noValidate>
          <div className="home-count-field">
            <label className="field-label" htmlFor={`asset-count-${asset.id}-input`}>
              Cumulative count
            </label>
            <div className="home-count-stepper">
              <button
                type="button"
                aria-label={`Decrease cumulative count for ${asset.name}`}
                disabled={!canDecrement}
                onClick={() => stepCount(-1)}
              >
                <Minus size={19} aria-hidden="true" />
              </button>
              <input
                id={`asset-count-${asset.id}-input`}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={countInput}
                aria-invalid={countError ? "true" : undefined}
                aria-describedby={countError ? countErrorId : undefined}
                onChange={(e) => setCountInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowUp") {
                    e.preventDefault()
                    if (canIncrement) stepCount(1)
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault()
                    if (canDecrement) stepCount(-1)
                  }
                }}
              />
              <button
                type="button"
                aria-label={`Increase cumulative count for ${asset.name}`}
                disabled={!canIncrement}
                onClick={() => stepCount(1)}
              >
                <Plus size={19} aria-hidden="true" />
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
