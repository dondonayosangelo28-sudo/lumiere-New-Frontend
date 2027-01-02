import { ChevronDown } from "lucide-react"
import EventAssets from "./EventAssets"
import type { CrewEntry } from "./workspace"
import type { FieldIncidentReport } from "../../operations/store"
import { describeLocation, formatSavedAt } from "./stage-record"
import { getCheckpointPhotos } from "./reference-photos"

type PhotoSelection = {
  label: string
  photos: string[]
  index: number
}

type Props = {
  entry: CrewEntry
  phase: "arrival" | "pullout"
  hasTrucks: boolean
  reports: FieldIncidentReport[]
  open: (viewer: PhotoSelection) => void
}

export default function CheckpointHistory({
  entry,
  phase,
  hasTrucks,
  reports,
  open,
}: Props) {
  const { order } = entry.scope
  const evidence =
    phase === "arrival" ? order.venueArrival : order.postEventPullOut
  const archived = (order.dispatchBatches ?? []).filter(
    (b) =>
      b.direction === "outbound" && (b.deletedAt || b.stage === "Cancelled"),
  )
  const notes = (order.venueNotes ?? []).filter(
    (n) =>
      !n.batchId ||
      !hasTrucks ||
      archived.some((b) => b.id === n.batchId) ||
      order.warehouseClosed,
  )
  const label = phase === "arrival" ? "Arrival proof" : "Pull-out proof"
  function photos(title: string, urls: string[]) {
    if (!urls.length) return null
    return (
      <div className="flex flex-wrap gap-2">
        {urls.map((src, index) => (
          <button
            key={index}
            type="button"
            onClick={() => open({ label: title, photos: urls, index })}
          >
            <img
              src={src}
              alt={title + " " + (index + 1)}
              className="size-16 rounded-lg object-cover"
            />
          </button>
        ))}
      </div>
    )
  }

  function proof(record: typeof evidence, title: string) {
    if (!record) return null
    const time =
      "submittedAt" in record ? record.submittedAt : record.confirmedAt
    return (
      <div key={title} className="checkpoint-record record-proof">
        <div className="grid gap-1">
          <strong>{title}</strong>
          <span>
            {formatSavedAt(new Date(time))} ·{" "}
            {describeLocation(record.location ?? { status: "not-shared" })}
          </span>
          {record.notes && <span>{record.notes}</span>}
        </div>
        {photos(title, getCheckpointPhotos(record))}
      </div>
    )
  }

  return (
    <>
      {(!hasTrucks || order.warehouseClosed) && proof(evidence, label)}
      {archived.map((b) =>
        proof(
          phase === "arrival" ? b.venueArrival : b.postEventPullOut,
          label + " · " + b.id,
        ),
      )}
      {order.warehouseClosed || (!hasTrucks && evidence) ? (
        <EventAssets entry={entry} />
      ) : null}
      {notes.map((note) => (
        <div
          className="checkpoint-record"
          key={JSON.stringify([note.batchId, note.lineId])}
        >
          <strong>Venue note · {note.name}</strong>
          <span>
            {note.type} × {note.quantity} · {note.note}
          </span>
          {photos(note.name, note.photoUrls)}
        </div>
      ))}
      {reports.length > 0 && (
        <details className="record-details">
          <summary>
            Report history ({reports.length})
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          {reports.map((r) => {
            const isRejected =
              r.resolutionStatus === "Resolved" &&
              r.resolutionType === "Recovered"
            return (
              <div className="checkpoint-record" key={r.id}>
                <div className="flex items-center justify-between gap-2">
                  <strong>
                    {r.itemName}
                    {r.batchId && " · " + r.batchId}
                  </strong>
                  <span
                    className={
                      "record-status " +
                      (r.resolutionStatus === "Pending"
                        ? "pending"
                        : isRejected
                          ? "rejected"
                          : "validated")
                    }
                  >
                    {r.resolutionStatus === "Pending"
                      ? "Waiting for checking"
                      : isRejected
                        ? "Rejected"
                        : "Validated"}
                  </span>
                </div>
                <span>
                  {r.reportType} × {r.quantity} · {r.checkpoint} ·{" "}
                  {formatSavedAt(new Date(r.submittedAt))}
                  {r.description?.trim() ? ` · ${r.description.trim()}` : ""}
                </span>
                {photos(r.itemName, getCheckpointPhotos(r))}
                {r.resolutionNotes &&
                  (isRejected ? (
                    <div className="report-rejection-box">
                      <span className="report-rejection-label">
                        Rejection reason
                      </span>
                      <span className="report-rejection-text">
                        {r.resolutionNotes}
                      </span>
                    </div>
                  ) : (
                    <span>{r.resolutionNotes}</span>
                  ))}
              </div>
            )
          })}
        </details>
      )}
    </>
  )
}
