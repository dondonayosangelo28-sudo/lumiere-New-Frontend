import { notifyGroundCrewResult, useGroundCrewNotify } from "./feedback"
import { useState } from "react"
import { matchesAccountRef } from "../../operations/identity-helpers"
import { ArrowLeft } from "lucide-react"
import { Button } from "../../components/ui/ui"
import {
  advanceDispatchBatchStage,
  isBatchReturnInTransit,
  submitArrivalCheckpoint,
  submitFinalReturnChecklist,
  updateTripItemReturnedQuantity,
  updateManifestReturnedQuantity,
  type OpsActor,
} from "../../operations/store"
import { compressImageToDataUrl } from "./ground-crew-model"
import { ProofUpload } from "./proof-upload"
import {
  getCheckpointPhotos,
  ReferencePhotoViewer,
} from "./reference-photos"
import type { WarehouseOrderRequest } from "../../operations/store"

export function getSubmittedWarehouseArrivalProofGroups(
  order: Pick<WarehouseOrderRequest, "dispatchBatches" | "warehouseArrival">,
): Array<{ key: string; title: string; photos: string[] }> {
  const trips = (order.dispatchBatches ?? []).filter(
    (b) => !b.deletedAt && b.stage !== "Cancelled",
  )
  const tripGroups = trips
    .filter((t) => Boolean(t.warehouseArrival))
    .map((t) => ({
      key: t.id,
      title: `${t.id} · ${t.returnPlateNumber ?? t.plateNumber}`,
      photos: getCheckpointPhotos(t.warehouseArrival),
    }))
    .filter((group) => group.photos.length > 0)

  if (tripGroups.length > 0) return tripGroups

  if (order.warehouseArrival) {
    const eventPhotos = getCheckpointPhotos(order.warehouseArrival)
    if (eventPhotos.length > 0) {
      return [
        {
          key: "event",
          title: "Warehouse Arrival",
          photos: eventPhotos,
        },
      ]
    }
  }
  return []
}
import type { CrewEntry } from "./workspace"

export default function ReturnAudit({
  actor,
  entry,
  onBack,
}: {
  actor: OpsActor
  entry: CrewEntry
  onBack: () => void
}) {
  const {
    scope: { order },
  } = entry
  const notify = useGroundCrewNotify()
  const [photos, setPhotos] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [savingCounts, setSavingCounts] = useState(false)
  const [markingBatchId, setMarkingBatchId] = useState<string | null>(null)
  const [submittingAudit, setSubmittingAudit] = useState(false)
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [selectedBatchId, setSelectedBatchId] = useState("")
  const [proofViewer, setProofViewer] = useState<{
    label: string
    photos: string[]
    index: number
  } | null>(null)
  const trips = (order.dispatchBatches ?? []).filter(
    (b) => !b.deletedAt && b.stage !== "Cancelled",
  )
  const pendingArrivalTrips = trips.filter(
    (t) =>
      !t.warehouseArrival &&
      t.stage !== "Returned" &&
      (t.stage === "Return loading" ||
        t.stage === "Return in transit" ||
        (t.direction === "return" &&
          (t.stage === "Loaded" || t.stage === "In Transit"))),
  )
  const effectiveBatchId = pendingArrivalTrips.some(
    (t) => t.id === selectedBatchId,
  )
    ? selectedBatchId
    : (pendingArrivalTrips[0]?.id ?? "")
  const submittedProofGroups = getSubmittedWarehouseArrivalProofGroups(order)
  const pending = trips.filter((t) => t.stage !== "Returned")
  const rows = pending.flatMap((t) =>
    t.items.map((i) => ({
      id: t.id + ":" + i.manifestLineId,
      label: t.plateNumber + " · " + i.name,
      max:
        t.direction === "outbound"
          ? (i.returnPlannedQty ?? (i.actualQty || i.plannedQty))
          : i.plannedQty,
      current: i.returnCounted ? i.returnActualQty : undefined,
      save: (qty: number) =>
        updateTripItemReturnedQuantity(
          actor,
          order.eventId,
          t.id,
          i.manifestLineId,
          qty,
        ),
    })),
  )
  for (const line of order.stockLines) {
    if (
      !line.loadedQty ||
      trips.some((t) =>
        t.items.some(
          (i) => i.assetId === line.assetId || i.itemCode === line.assetCode,
        ),
      )
    )
      continue
    rows.push({
      id: line.assetId,
      label: line.name,
      max: line.loadedQty,
      current: line.returnCounted ? line.returnedQty : undefined,
      save: (qty) =>
        updateManifestReturnedQuantity(actor, order.eventId, line.assetId, qty),
    })
  }
  const values = rows.map((r) => counts[r.id] ?? String(r.current ?? ""))
  const invalid = values.some((v, i) => {
    const trimmed = v.trim()
    if (!/^\d+$/.test(trimmed)) return true
    const num = Number(trimmed)
    return num < 0 || num > rows[i].max
  })
  const hasUnsavedChanges = rows.some((r, i) => {
    if (r.current === undefined) return true
    const trimmed = values[i].trim()
    if (!/^\d+$/.test(trimmed)) return true
    return Number(trimmed) !== r.current
  })
  const isEventLead = matchesAccountRef(
    { accountId: order.teamLeadAccountId, email: order.teamLeadEmail },
    actor,
  )
  const canSubmitAudit =
    isEventLead &&
    pending.length === 0 &&
    Boolean(order.warehouseArrival) &&
    !invalid &&
    !hasUnsavedChanges &&
    !order.stockLines.some(
      (line) => line.loadedQty > 0 && !line.returnCounted && !line.legacyReturnUncertain,
    )
  async function arrive() {
    if (!photos.length || busy) return
    setBusy(true)
    try {
      const photoUrl = await compressImageToDataUrl(photos[0])
      notifyGroundCrewResult(
        notify,
        await submitArrivalCheckpoint(actor, {
          eventId: order.eventId,
          batchId: trips.length > 0 ? effectiveBatchId || undefined : undefined,
          checkpoint: "Warehouse Arrival",
          photoUrl,
          notes: "",
        }),
        "Warehouse arrival recorded.",
      )
    } catch {
      notify("Invalid arrival photo.")
    } finally {
      setBusy(false)
    }
  }
  async function saveCounts() {
    if (savingCounts || invalid || !hasUnsavedChanges) return
    setSavingCounts(true)
    try {
      const savedIds: string[] = []
      for (const [i, row] of rows.entries()) {
        const nextVal = Number(values[i].trim())
        if (row.current === undefined || row.current !== nextVal) {
          if (!notifyGroundCrewResult(notify, await row.save(nextVal), "")) {
            return
          }
          savedIds.push(row.id)
        }
      }
      if (savedIds.length > 0) {
        setCounts((prev) => {
          const next = { ...prev }
          for (const id of savedIds) delete next[id]
          return next
        })
        notify("Return counts saved.", "success")
      }
    } finally {
      setSavingCounts(false)
    }
  }
  async function markTruckReturned(batchId: string) {
    if (markingBatchId) return
    setMarkingBatchId(batchId)
    try {
      notifyGroundCrewResult(
        notify,
        await advanceDispatchBatchStage(actor, {
          eventId: order.eventId,
          batchId,
          nextStage: "Returned",
        }),
        `Truck ${batchId} marked as returned.`,
      )
    } finally {
      setMarkingBatchId(null)
    }
  }
  async function submitAudit() {
    if (submittingAudit || !canSubmitAudit) return
    setSubmittingAudit(true)
    try {
      notifyGroundCrewResult(
        notify,
        await submitFinalReturnChecklist(actor, order.eventId, ""),
        "Return audit submitted.",
      )
    } finally {
      setSubmittingAudit(false)
    }
  }
  return (
    <section className="max-w-[720px] lg:max-w-none space-y-4">
      <button className="back-link" onClick={onBack}>
        <ArrowLeft size={16} /> Back
      </button>
      <div className="page-heading">
        <div>
          <div className="eyebrow">{order.eventTitle}</div>
          <h1>Warehouse Return Audit</h1>
        </div>
      </div>
      {order.returnChecklist || order.warehouseClosed ? (
        <p>Return audit complete.</p>
      ) : (trips.length > 0 ? pendingArrivalTrips.length > 0 : !order.warehouseArrival) ? (
        <>
          {trips.length > 0 && (
            <label className="block text-xs font-medium">
              <span>Select returning truck</span>
              <select
                aria-label="Select returning truck"
                value={effectiveBatchId}
                onChange={(e) => setSelectedBatchId(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-line bg-card px-2.5 text-xs text-foreground"
              >
                {pendingArrivalTrips.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id} · {t.returnVehicleType ?? t.vehicleType} (
                    {t.returnPlateNumber ?? t.plateNumber})
                  </option>
                ))}
              </select>
            </label>
          )}
          <ProofUpload
            id="warehouse-proof"
            files={photos}
            onChange={setPhotos}
            maxFiles={1}
            title="Warehouse arrival photo"
            compact
          />
          <Button disabled={!photos.length || busy} onClick={arrive}>
            Confirm warehouse arrival
          </Button>
        </>
      ) : (
        <>
          {rows.length > 0 && (
            <div className="flat-card">
              {rows.map((row, i) => (
                <label className="flat-row return-audit-row" key={row.id}>
                  <span className="return-audit-label">
                    {row.label} · {row.max} expected
                  </span>
                  <input
                    type="number"
                    className="return-audit-input rounded-lg border border-edge bg-elev p-2 text-center tabular-nums"
                    min={0}
                    max={row.max}
                    value={values[i]}
                    onChange={(e) =>
                      setCounts({ ...counts, [row.id]: e.target.value })
                    }
                  />
                </label>
              ))}
            </div>
          )}
          {rows.length > 0 && hasUnsavedChanges ? (
            <Button
              disabled={savingCounts || invalid}
              onClick={saveCounts}
            >
              {savingCounts ? "Saving…" : "Save return counts"}
            </Button>
          ) : (
            <Button
              disabled={!canSubmitAudit || submittingAudit}
              onClick={submitAudit}
            >
              {submittingAudit ? "Submitting…" : "Submit return audit"}
            </Button>
          )}
          {pending.length > 0 && (
            <div className="space-y-2 rounded-xl border border-edge bg-card p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Pending truck returns
              </div>
              {pending.map((t) => {
                const hasArrivalProof = Boolean(
                  t.warehouseArrival?.photoUrl || order.warehouseArrival?.photoUrl,
                )
                const allTruckCountsSaved = t.items.every(
                  (item) => item.returnCounted,
                )
                const eligibleToReturn =
                  isEventLead &&
                  isBatchReturnInTransit(t) &&
                  hasArrivalProof &&
                  allTruckCountsSaved
                return (
                  <div
                    key={t.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 first:border-t-0 first:pt-0"
                  >
                    <div className="min-w-0 text-xs">
                      <p className="font-medium text-foreground">
                        {t.id} · {t.returnPlateNumber ?? t.plateNumber} ({t.stage})
                      </p>
                      {!isBatchReturnInTransit(t) ? (
                        <p className="text-muted-foreground">
                          Must be in return transit before marking returned.
                        </p>
                      ) : !hasArrivalProof ? (
                        <p className="text-muted-foreground">
                          Warehouse Arrival proof required.
                        </p>
                      ) : !allTruckCountsSaved ? (
                        <p className="text-muted-foreground">
                          Save all return counts for this truck first.
                        </p>
                      ) : null}
                    </div>
                    {isEventLead && (
                      <Button
                        variant="outline"
                        disabled={!eligibleToReturn || markingBatchId !== null}
                        onClick={() => markTruckReturned(t.id)}
                      >
                        {markingBatchId === t.id ? "Marking…" : "Mark as returned"}
                      </Button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}
      {submittedProofGroups.length > 0 && (
        <div className="space-y-3 rounded-xl border border-edge bg-card p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Submitted Warehouse Arrival Proof
          </div>
          {submittedProofGroups.map((group) => (
            <div key={group.key} className="space-y-2">
              <div className="text-xs font-medium">{group.title}</div>
              <div className="flex flex-wrap gap-2">
                {group.photos.map((src, i) => (
                  <button
                    type="button"
                    key={i}
                    onClick={() =>
                      setProofViewer({
                        label: `${group.title} proof`,
                        photos: group.photos,
                        index: i,
                      })
                    }
                    aria-label={`Open ${group.title} proof ${i + 1}`}
                    className="cursor-pointer overflow-hidden rounded-lg border border-edge/60 p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <img
                      src={src}
                      alt={`${group.title} proof ${i + 1}`}
                      className="block size-20 rounded-lg object-cover"
                    />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {proofViewer && (
        <ReferencePhotoViewer
          photos={proofViewer.photos.map((src, i) => ({
            id: `${proofViewer.label}-${i}`,
            label: `${proofViewer.label} ${i + 1}`,
            src,
          }))}
          index={proofViewer.index}
          onIndexChange={(nextIndex) =>
            setProofViewer((prev) =>
              prev ? { ...prev, index: nextIndex } : null,
            )
          }
          onClose={() => setProofViewer(null)}
          ariaLabel={`${proofViewer.label}s`}
        />
      )}
    </section>
  )
}
