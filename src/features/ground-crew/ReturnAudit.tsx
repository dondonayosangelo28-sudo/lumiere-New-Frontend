import { notifyGroundCrewResult, useGroundCrewNotify } from "./feedback"
import { useState } from "react"
import { ArrowLeft } from "lucide-react"
import { Button } from "../../components/ui/ui"
import {
  submitArrivalCheckpoint,
  submitFinalReturnChecklist,
  updateTripItemReturnedQuantity,
  updateManifestReturnedQuantity,
  type OpsActor,
} from "../../operations/store"
import { compressImageToDataUrl } from "./ground-crew-model"
import { ProofUpload } from "./proof-upload"
import { getCheckpointPhotos, ReferencePhotoViewer } from "./reference-photos"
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
  const arrivedReturnTrips = trips.filter((t) => Boolean(t.warehouseArrival))
  const submittedProofGroups = (
    arrivedReturnTrips.length > 0
      ? arrivedReturnTrips.map((t) => ({
          key: t.id,
          title: `${t.id} · ${t.returnPlateNumber ?? t.plateNumber}`,
          photos: getCheckpointPhotos(t.warehouseArrival),
        }))
      : order.warehouseArrival
        ? [
            {
              key: "event",
              title: "Warehouse Arrival",
              photos: getCheckpointPhotos(order.warehouseArrival),
            },
          ]
        : []
  ).filter((group) => group.photos.length > 0)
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
        updateManifestReturnedQuantity(order.eventId, line.assetId, qty),
    })
  }
  const values = rows.map((r) => counts[r.id] ?? String(r.current ?? ""))
  const invalid = values.some(
    (v, i) => !v || !Number.isInteger(+v) || +v < 0 || +v > rows[i].max,
  )
  async function arrive() {
    if (!photos.length || busy) return
    setBusy(true)
    try {
      const photoUrl = await compressImageToDataUrl(photos[0])
      notifyGroundCrewResult(
        notify,
        submitArrivalCheckpoint(actor, {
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
  function save() {
    if (invalid) return
    for (const [i, row] of rows.entries()) {
      if (
        row.current !== +values[i] &&
        !notifyGroundCrewResult(notify, row.save(+values[i]), "")
      )
        return
    }
    if (pending.length)
      notify(
        "Counts saved. Warehouse must confirm the truck returns.",
        "success",
      )
    else
      notifyGroundCrewResult(
        notify,
        submitFinalReturnChecklist(actor, order.eventId, ""),
        "Return audit submitted.",
      )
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
          {pending.length > 0 && (
            <p>
              Warehouse must mark each truck returned before final submission.
            </p>
          )}
          <Button disabled={invalid} onClick={save}>
            {pending.length ? "Save return counts" : "Submit return audit"}
          </Button>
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
