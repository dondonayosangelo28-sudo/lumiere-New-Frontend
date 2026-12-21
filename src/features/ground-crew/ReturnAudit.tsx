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
  const trips = (order.dispatchBatches ?? []).filter(
    (b) => !b.deletedAt && b.stage !== "Cancelled",
  )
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
      ) : !order.warehouseArrival ? (
        <>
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
    </section>
  )
}
