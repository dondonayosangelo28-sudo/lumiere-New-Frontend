import { notifyGroundCrewResult, useGroundCrewNotify } from "./feedback"
import { useState } from "react"
import { matchesAccountRef } from "../../operations/identity-helpers"
import { ArrowLeft } from "lucide-react"
import { Button } from "../../components/ui/ui"
import {
  advanceDispatchBatchStage,
  submitArrivalCheckpoint,
  submitFinalReturnChecklist,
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

export default function WarehouseArrival({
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
  const [proof, setProof] = useState<{ truckId?: string; files: File[] }>({ files: [] })
  const [busy, setBusy] = useState(false)
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [damage, setDamage] = useState<Record<string, { qty: string; files: File[]; note: string }>>({})
  const [selectedBatchId, setSelectedBatchId] = useState("")
  const [proofViewer, setProofViewer] = useState<{
    label: string
    photos: string[]
    index: number
  } | null>(null)
  const trips = (order.dispatchBatches ?? []).filter(
    (b) => !b.deletedAt && b.stage !== "Cancelled",
  )
  const pending = trips.filter(t => t.stage !== "Returned")
  const arriving = pending.filter(t =>
    t.stage === "Return loading" || t.stage === "Return in transit" ||
    (t.direction === "return" && (t.stage === "Loaded" || t.stage === "In Transit")),
  )
  const truck = arriving.find(t => t.id === selectedBatchId) ?? arriving[0]
  const photos = proof.truckId === truck?.id ? proof.files : []
  const submittedProofGroups = getSubmittedWarehouseArrivalProofGroups(order)
  const needsPhoto = truck ? !truck.warehouseArrival?.photoUrl : !order.warehouseArrival?.photoUrl
  const rows = (truck?.items ?? []).map(item => ({
    id: item.manifestLineId,
    label: item.name,
    max: truck?.direction === "outbound"
      ? item.returnPlannedQty ?? (item.actualQty || item.plannedQty)
      : item.plannedQty,
    current: item.returnCounted ? item.returnActualQty : undefined,
  }))
  // Older events can contain individual loaded lines outside any truck.
  const extra = pending.length <= 1 ? order.stockLines.filter(line =>
    line.loadedQty > 0 && !trips.some(t => t.items.some(item =>
      (item.assetId ?? item.manifestLineId) === line.assetId || item.itemCode === line.assetCode)),
  ) : []
  const allRows = [...rows, ...extra.map(line => ({
    id: line.assetId, label: line.name, max: line.loadedQty,
    current: line.returnCounted ? line.returnedQty : undefined,
  }))]
  const keyFor = (id: string) => JSON.stringify([truck?.id, id])
  const values = allRows.map(row => counts[keyFor(row.id)] ?? String(row.current ?? ""))
  const invalid = values.some((v, i) => !/^\d+$/.test(v) || Number(v) > allRows[i].max)
  const isEventLead = matchesAccountRef(
    { accountId: order.teamLeadAccountId, email: order.teamLeadEmail }, actor,
  )
  async function confirmReturn() {
    if (busy || !isEventLead || invalid || (needsPhoto && !photos.length)) return
    setBusy(true)
    try {
      const photoUrl = needsPhoto ? await compressImageToDataUrl(photos[0]) : undefined
      const quantities = Object.fromEntries(allRows.map((row, i) => [row.id, Number(values[i])]))
      if (!truck && photoUrl && !notifyGroundCrewResult(notify,
        await submitArrivalCheckpoint(actor, {
          eventId: order.eventId, checkpoint: "Warehouse Arrival", photoUrl, notes: "",
        }), "")) return
      for (const line of extra) {
        if (line.returnCounted && line.returnedQty === quantities[line.assetId]) continue
        if (!notifyGroundCrewResult(notify, await updateManifestReturnedQuantity(
          actor, order.eventId, line.assetId, quantities[line.assetId],
        ), "")) return
      }
      const newDamage: Record<string, { quantity: number; photoUrl: string; description: string }> = {}
      for (const row of rows) {
        const report = damage[keyFor(row.id)]
        if (!report?.qty || Number(report.qty) === 0) continue
        if (!/^\d+$/.test(report.qty) || Number(report.qty) > quantities[row.id] ||
            !report.files.length || !report.note.trim()) {
          notify("Check the damaged quantity, description and photo for " + row.label + ".")
          return
        }
        newDamage[row.id] = {
          quantity: Number(report.qty), description: report.note.trim(),
          photoUrl: await compressImageToDataUrl(report.files[0]),
        }
      }
      const result = truck
        ? await advanceDispatchBatchStage(actor, {
            eventId: order.eventId, batchId: truck.id, nextStage: "Returned",
            evidence: { photoUrl }, newDamage,
            counts: Object.fromEntries(rows.map(row => [row.id, quantities[row.id]])),
          })
        : await submitFinalReturnChecklist(actor, order.eventId, "")
      if (notifyGroundCrewResult(notify, result, "Return confirmed.")) {
        setProof({ files: [] })
        setSelectedBatchId("")
        setCounts({})
        setDamage({})
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not confirm this return.")
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="gc-warehouse-arrival max-w-[720px] lg:max-w-none space-y-4">
      <button className="back-link" onClick={onBack}>
        <ArrowLeft size={16} /> Back
      </button>
      <div className="page-heading">
        <div>
          <div className="eyebrow">{order.eventTitle}</div>
          <h1>Warehouse Arrival</h1>
        </div>
      </div>
      {order.warehouseClosed ? (
        <p>Event completed.</p>
      ) : pending.length > 0 && !truck ? (
        <p>Waiting for the returning truck.</p>
      ) : (
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          {truck && (
            <label className="block text-xs font-medium">
              <span>Returning truck</span>
              <select
                value={truck.id}
                onChange={e => { setSelectedBatchId(e.target.value); setProof({ files: [] }) }}
                className="mt-1 h-9 w-full rounded-md border border-line bg-card px-2.5 text-xs text-foreground"
              >
                {arriving.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.id} · {t.returnPlateNumber ?? t.plateNumber}
                  </option>
                ))}
              </select>
            </label>
          )}
          {needsPhoto && (
            <ProofUpload key={truck?.id} id="warehouse-proof" files={photos}
              onChange={files => setProof({ truckId: truck?.id, files })} maxFiles={1} title="Warehouse arrival photo" compact />
          )}
          {allRows.length > 0 && (
            <>
              <p className="text-xs text-muted-foreground">
                Enter the units received, including damaged items. Missing units are reported automatically.
              </p>
              <div className="flat-card">
                {allRows.map((row, i) => (
                  <label className="flat-row return-audit-row" key={row.id}>
                    <span className="return-audit-label">{row.label} · {row.max} expected</span>
                    <input type="number" inputMode="numeric" min={0} max={row.max}
                      className="return-audit-input rounded-lg border border-edge bg-elev p-2 text-center tabular-nums"
                      value={values[i]}
                      onChange={e => setCounts({ ...counts, [keyFor(row.id)]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
            </>
          )}
          {rows.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer font-medium">Report new damage</summary>
              {rows.map((row, i) => {
                const key = keyFor(row.id)
                const report = damage[key] ?? { qty: "", files: [], note: "" }
                const update = (patch: Partial<typeof report>) =>
                  setDamage(prev => ({ ...prev, [key]: { ...report, ...patch } }))
                return (
                  <div key={key} className="mt-3 space-y-2">
                    <label className="flex items-center justify-between gap-2">
                      {row.label}
                      <input type="number" min={0} max={Number(values[i])} placeholder="0"
                        className="return-audit-input rounded-lg border border-edge bg-elev p-2 text-center"
                        value={report.qty} onChange={e => update({ qty: e.target.value })} />
                    </label>
                    {Number(report.qty) > 0 && (
                      <>
                        <input className="w-full rounded-lg border border-edge bg-elev p-2"
                          aria-label={"Damage description for " + row.label} placeholder="Describe the damage"
                          value={report.note} onChange={e => update({ note: e.target.value })} />
                        <ProofUpload id={"damage-" + i} title="Damage photo" maxFiles={1}
                          files={report.files} onChange={files => update({ files })} compact />
                      </>
                    )}
                  </div>
                )
              })}
            </details>
          )}
          <Button disabled={!isEventLead || busy || invalid || (needsPhoto && !photos.length)} onClick={confirmReturn}>
            {busy ? "Confirming…" : "Mark as returned"}
          </Button>
        </fieldset>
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
