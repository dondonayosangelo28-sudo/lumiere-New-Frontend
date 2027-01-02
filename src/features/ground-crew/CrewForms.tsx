import { qualityInspectionEnabled } from "../../operations/quality-inspection"
import { notifyGroundCrewResult, useGroundCrewNotify } from "./feedback"
import { useState } from "react"
import { ArrowLeft, ShieldCheck } from "lucide-react"
import { Button } from "../../components/ui/ui"
import {
  saveLeadAttendanceRoster,
  submitDailyGroupProgressReport,
  submitProductionJobForVerification,
  type OpsActor,
} from "../../operations/store"
import {
  compressImageToDataUrl,
  formatShortDateKey,
  getManilaTodayKey,
} from "./ground-crew-model"
import OnsiteAttendance from "./OnsiteAttendance"
import { AssetPage } from "./asset-page"
import { ProofUpload } from "./proof-upload"
import { needsUpdate, type Attendance, type CrewEntry } from "./workspace"
import type { HomeAsset } from "./home-production"

export function AttendancePage({
  row,
  actor,
  onBack,
}: {
  row: Attendance
  actor: OpsActor
  onBack: () => void
}) {
  const notify = useGroundCrewNotify()
  const [draft, setDraft] = useState<Record<string, boolean | null>>({})
  const members = row.members.map((m) => ({
    ...m,
    present: m.log && m.log.status !== "Sent back"
      ? m.log.attendance !== "Absent"
      : (m.crewAccountId ?? m.crewEmail) in draft
        ? draft[m.crewAccountId ?? m.crewEmail] ?? undefined
        : m.log ? m.log.attendance !== "Absent" : undefined,
  }))
  const marked = members.filter((m) => m.present !== undefined)
  const present = marked.filter((m) => m.present).length
  async function submit() {
    if (!row.lead || row.done || marked.length !== members.length) return false
    const result = await saveLeadAttendanceRoster(actor, {
      eventId: row.eventId,
      workGroup: row.group,
      jobId: row.jobId,
      manilaDate: row.day,
      entries: members
        .filter((m) => !m.log || m.log.status === "Sent back")
        .map((m) => ({
          crewAccountId: m.crewAccountId,
          crewEmail: m.crewEmail,
          crewName: m.crewName,
          present: !!m.present,
        })),
    })
    return notifyGroundCrewResult(notify, result, "Attendance submitted.")
  }
  if (row.group === "Onsite") {
    return (
      <OnsiteAttendance
        row={row}
        members={members}
        onBack={onBack}
        onMark={changes => setDraft(prev => ({ ...prev, ...changes }))}
        onSubmit={submit}
      />
    )
  }
  return (
    <section className="attendance-page">
      <button className="back-link attendance-page-back" onClick={onBack}>
        <ArrowLeft size={16} /> Back
      </button>
      <header className="attendance-page-header">
        <div className="eyebrow">ATTENDANCE</div>
        <h1>{row.group} attendance</h1>
        <p>
          {formatShortDateKey(row.day)} · {row.title}
        </p>
      </header>
      {row.reason && (
        <p className="attendance-return attendance-page-return" role="status">
          <b>Sent back by Warehouse Operations</b> {row.reason}
        </p>
      )}
      <section className="attendance-roster flat-card">
        {members.map((m) => (
          <div className="attendance-row" key={m.crewAccountId ?? m.crewEmail}>
            <span className="attendance-avatar">
              {m.crewName
                .split(" ")
                .map((p) => p[0])
                .join("")
                .slice(0, 2)}
            </span>
            <span className="attendance-name">{m.crewName}</span>
            {m.log && m.log.status !== "Sent back" ? (
              <span
                className={
                  "attendance-status " +
                  (m.present ? "is-present" : "is-absent")
                }
              >
                {m.log.attendance}
              </span>
            ) : (
              <div
                className="attendance-options"
                role="group"
                aria-label={m.crewName + " attendance"}
              >
                {[true, false].map((v) => (
                  <button
                    key={String(v)}
                    aria-pressed={m.present === v}
                    className={m.present === v ? "selected" : ""}
                    onClick={() => setDraft(prev => ({ ...prev, [m.crewAccountId ?? m.crewEmail]: v }))}
                  >
                    {v ? "Present" : "Absent"}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </section>
      <p className="attendance-page-count">
        <span>
          {marked.length} of {members.length} marked
        </span>
        <span>
          {present} Present · {marked.length - present} Absent
        </span>
      </p>
      {!row.done && (
        <button
          className="attendance-submit"
          disabled={!members.length || marked.length !== members.length}
          onClick={submit}
        >
          Submit attendance
        </button>
      )}
    </section>
  )
}

export function ProductionPage({
  entry,
  asset,
  actor,
  onBack,
}: {
  entry: CrewEntry
  asset: HomeAsset
  actor: OpsActor
  onBack: () => void
}) {
  const notify = useGroundCrewNotify()
  const [photos, setPhotos] = useState<File[]>([])
  const [summary, setSummary] = useState("")
  const [busy, setBusy] = useState(false)
  const today = getManilaTodayKey()
  const job = entry.scope.assignedJobs.find((j) => j.job.id === asset.id)!.job
  const startsLabel =
    !qualityInspectionEnabled && today < asset.starts ? formatShortDateKey(asset.starts) : undefined
  async function saveAsset(jobId: string, count: number) {
    const result = await submitDailyGroupProgressReport(actor, {
      jobId,
      eventId: entry.event.id,
      manilaDate: today,
      summary: count + " of " + asset.total + " complete",
      cumulativeQty: count,
      photoUrls: [],
    })
    return notifyGroundCrewResult(notify, result, "")
  }
  async function submit() {
    if (busy) return
    setBusy(true)
    try {
      const photoUrls = await Promise.all(
        photos.map((f) => compressImageToDataUrl(f)),
      )
      notifyGroundCrewResult(
        notify,
        await submitProductionJobForVerification(actor, {
          jobId: asset.id,
          completedQty: asset.count,
          photoUrls,
          summary,
        }),
        "Sent to Warehouse for verification.",
      )
    } catch {
      notify("Choose a valid photo.")
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <AssetPage
        asset={asset}
        event={{
          ...entry.event,
          productionApproved: job.status === "Ready to Load",
        }}
        production={{ saveAsset, needsUpdate }}
        canUpdate={asset.canUpdate}
        startsLabel={startsLabel}
        backLabel="Back"
        onBack={onBack}
      />
      <div className="mt-3 max-w-[720px] lg:max-w-none space-y-3 text-sm">
        {job.status === "Needs Correction" && (
          <p>
            {job.correctionNotes || job.correctionRequests?.at(-1)?.explanation}
          </p>
        )}
        {asset.canUpdate && !startsLabel && asset.count === asset.total ? (
          <section className="panel-card flex flex-col">
            <h2 className="mb-3">Warehouse verification</h2>
            <ProofUpload
              id="finished-proof"
              title="Finished work"
              files={photos}
              onChange={setPhotos}
              compact
              disabled={busy}
            />
            <div className="mt-3 space-y-1.5">
              <label
                htmlFor="finished-work-description"
                className="block text-[13px] font-semibold text-foreground"
              >
                Description
              </label>
              <textarea
                id="finished-work-description"
                placeholder="Describe the completed work"
                className="w-full min-h-[96px]! rounded-md border border-border bg-field p-3 text-[13px]! text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </div>
            <Button
              type="button"
              disabled={busy || !photos.length || !summary.trim()}
              onClick={submit}
              className="mt-4 w-full"
            >
              {busy ? "Submitting…" : "Submit for verification"}
            </Button>
          </section>
        ) : (
          <p className="flex items-center gap-2 text-muted-foreground">
            {job.status === "Awaiting Verification" && (
              <ShieldCheck size={16} className="shrink-0" aria-hidden />
            )}
            {job.status}
          </p>
        )}
      </div>
    </>
  )
}
