import { useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  ClipboardList,
  Lock,
  Play,
  Send,
  Users,
} from 'lucide-react'
import { Badge, Button, Card, Field, Input } from '../../components/ui/ui'
import { fmtStamp, textareaCls } from '../event-manager/shared'
import {
  getActiveCrewBlockersForEvent,
  recordWorkerContributionAndHours,
  startProductionWorkerAssignment,
  submitAfterShiftWorkPhoto,
  submitDailyGroupProgressReport,
  submitProductionJobForVerification,
  useOperationsStore,
  type OpsActor,
} from '../../operations/store'
import {
  getManilaTodayKey,
  normalizeEmail,
  notifyGroundCrewResult,
  useGroundCrewNotify,
  type EventScopeInfo,
  type JobScopeInfo,
} from './ground-crew-model'
import { ProofUploadField, ReferencePhotos, type ReferencePhotoItem } from './ReferencePhotos'

type ContributionDraft = {
  draftLogId?: string
  manilaDate: string
  attendance: 'Present' | 'Partial' | 'Absent'
  hours: string
  progress: string
  summary: string
  blockerReason: string
  blockerTouched?: boolean
  photoUrl: string
}

function statusTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  if (status === 'Ready to Load' || status === 'Completed') return 'success'
  if (status === 'Awaiting Verification' || status === 'Submitted') return 'info'
  if (status === 'Needs Correction' || status === 'Sent back') return 'danger'
  if (status === 'In Production' || status === 'Assigned' || status === 'In Progress') return 'warning'
  return 'neutral'
}

export default function ProductionAssetView({
  actor,
  eventScope,
  jobScope,
  onBack,
  onOpenAttendance,
}: {
  actor: OpsActor
  eventScope: EventScopeInfo
  jobScope: JobScopeInfo
  onBack: () => void
  onOpenAttendance: (jobId: string) => void
}) {
  const state = useOperationsStore()
  const notify = useGroundCrewNotify()
  const email = normalizeEmail(actor.email)
  const { job, order } = jobScope
  const todayKey = getManilaTodayKey()
  const isClosed = Boolean(order.warehouseClosed)

  // Contribution form drafts per assignment
  const [selectedEntryByAsg, setSelectedEntryByAsg] = useState<Record<string, string>>({})
  const [contribDrafts, setContribDrafts] = useState<Record<string, ContributionDraft>>({})

  // Daily progress / verification submission form
  const [shiftLabel, setShiftLabel] = useState('Production Workshop Shift')
  const [photoUrl, setPhotoUrl] = useState(
    job.verifiedPhotoUrl || job.spec.referenceImages[0] || '/event-manager-images/corporate.jpg',
  )
  const [completedQty, setCompletedQty] = useState(() => String(job.spec.requestedQty))
  const [summary, setSummary] = useState('')

  // Group lead daily report state
  const [groupDate, setGroupDate] = useState(todayKey)
  const [groupSummary, setGroupSummary] = useState('')
  const [groupPhotoUrl, setGroupPhotoUrl] = useState('/event-manager-images/corporate.jpg')

  if (!jobScope.assigned) {
    return (
      <Card className="p-6 space-y-4">
        <div className="flex items-center gap-2 text-danger text-sm font-semibold">
          <Lock size={16} aria-hidden />
          <span>Access restricted to assigned crew</span>
        </div>
        <p className="text-sm text-muted-foreground">
          You are not assigned to <strong>{job.spec.name}</strong>. Switch to an event or production job assigned to your account.
        </p>
        <Button type="button" variant="outline" icon={ArrowLeft} onClick={onBack}>
          Back to Event
        </Button>
      </Card>
    )
  }

  const refPhotos: ReferencePhotoItem[] = [
    ...job.spec.referenceImages.map((url, idx) => ({
      id: `spec-img-${idx}`,
      url,
      label: `${job.spec.name} Ref ${idx + 1}`,
    })),
    ...(order.moodBoardPins ?? [])
      .filter((p) => Boolean(p.image))
      .map((p) => ({
        id: `pin-${p.id}`,
        url: p.image!,
        label: p.title || 'Mood board pin',
      })),
  ]

  const linkedPhotos = state.afterShiftPhotos.filter(
    (p) => p.eventId === order.eventId && p.fabricationJobId === job.id,
  )
  const openCorrections = (job.correctionRequests ?? []).filter((c) => !c.resolvedAt)
  const latestCorrection = openCorrections[openCorrections.length - 1]
  const mode = job.assignmentMode ?? 'group'
  const leadName = job.productionLeadName || job.productionLeadEmail || job.inheritedLeadName || 'Unassigned'
  const isSubmissionLocked =
    isClosed || job.status === 'Ready to Load' || job.status === 'Awaiting Verification'

  const getContribDraft = (asgId: string, fallbackProgress: number) => {
    const savedLogs = (job.contributions ?? []).filter(
      (c) =>
        c.assignmentId === asgId &&
        normalizeEmail(c.crewEmail) === email &&
        (c.status === 'Saved' || c.status === 'Sent back'),
    )
    const explicit = selectedEntryByAsg[asgId]
    let activeKey = '__new__'
    let activeLog: typeof savedLogs[number] | undefined
    if (explicit === '__new__') {
      activeKey = '__new__'
    } else if (explicit && savedLogs.some((l) => l.id === explicit)) {
      activeKey = explicit
      activeLog = savedLogs.find((l) => l.id === explicit)
    } else if (savedLogs.length > 0) {
      activeKey = savedLogs[0]!.id
      activeLog = savedLogs[0]
    }
    const draftKey = `${asgId}::${activeKey}`
    const draft: ContributionDraft =
      contribDrafts[draftKey] ??
      (activeLog
        ? {
            draftLogId: activeLog.id,
            manilaDate: activeLog.manilaDate,
            attendance: activeLog.attendance,
            hours: String(activeLog.actualProductiveHours),
            progress: String(activeLog.progressPercent ?? fallbackProgress),
            summary: activeLog.contributionSummary,
            blockerReason: activeLog.blockerReason ?? '',
            blockerTouched: false,
            photoUrl: activeLog.photoUrls[0] ?? '',
          }
        : {
            manilaDate: todayKey,
            attendance: 'Present',
            hours: '8',
            progress: String(fallbackProgress),
            summary: '',
            blockerReason: '',
            blockerTouched: false,
            photoUrl: '',
          })

    return { savedLogs, activeKey, draftKey, draft }
  }

  const updateContribDraft = (draftKey: string, patch: Partial<ContributionDraft>, base: ContributionDraft) => {
    setContribDrafts((prev) => ({ ...prev, [draftKey]: { ...base, ...patch } }))
  }

  return (
    <div className="gc-page">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft size={14} aria-hidden />
            <span>Back to {order.eventTitle}</span>
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-foreground">{job.spec.name}</h1>
            <Badge tone={statusTone(job.status)}>{job.status}</Badge>
            <Badge tone={jobScope.isProductionLead ? 'info' : 'neutral'}>{jobScope.roleLabel}</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {order.eventTitle} · Required qty: <strong className="text-foreground">{job.spec.requestedQty}</strong> · Mode: {mode === 'group' ? 'Group' : 'Individual'} · Lead: {leadName}
          </p>
        </div>

        {jobScope.isProductionLead && (
          <Button
            type="button"
            variant="outline"
            icon={Users}
            onClick={() => onOpenAttendance(job.id)}
          >
            Production attendance
          </Button>
        )}
      </div>

      {/* Correction Banner */}
      {latestCorrection && (
        <Card className="border-danger/40 bg-danger/[0.06] p-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-danger">
            <AlertTriangle size={16} aria-hidden />
            <span>Warehouse requested corrections (Round {latestCorrection.round})</span>
          </div>
          <p className="text-xs text-foreground">{latestCorrection.explanation}</p>
          <p className="text-[11px] text-muted-foreground">
            Requested by {latestCorrection.requestedByName} at {fmtStamp(latestCorrection.requestedAt)}
          </p>
        </Card>
      )}

      {/* Specs & Reference Photos */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5 space-y-3">
          <h2 className="text-sm font-semibold text-foreground">Build specifications</h2>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <div>
              <dt className="text-muted-foreground">Dimensions</dt>
              <dd className="font-medium text-foreground">{job.spec.dimensions || 'Standard'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Quantity</dt>
              <dd className="font-medium text-foreground">{job.spec.requestedQty} units</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Materials</dt>
              <dd className="font-medium text-foreground">{job.spec.materials || 'Not specified'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Colors / Finish</dt>
              <dd className="font-medium text-foreground">
                {[job.spec.colors, job.spec.finish].filter(Boolean).join(' · ') || 'Not specified'}
              </dd>
            </div>
            {job.productionWindow && (
              <div className="col-span-2">
                <dt className="text-muted-foreground">Production window</dt>
                <dd className="font-medium text-foreground">
                  {job.productionWindow.startDate} to {job.productionWindow.deadlineDate} ({job.productionWindow.availableProductionDays} days)
                </dd>
              </div>
            )}
          </dl>
          <div className="border-t border-line pt-3 text-xs">
            <p className="font-medium text-muted-foreground mb-1">Build instructions</p>
            <p className="text-foreground whitespace-pre-line">
              {job.spec.buildInstructions || 'Follow approved dimensions and finish specifications.'}
            </p>
          </div>
        </Card>

        <Card className="p-5 space-y-3">
          <h2 className="text-sm font-semibold text-foreground">Reference &amp; Mood Board Photos</h2>
          <ReferencePhotos photos={refPhotos} />
          {order.moodBoardNotes && (
            <p className="text-xs text-muted-foreground border-t border-line pt-3">{order.moodBoardNotes}</p>
          )}
        </Card>
      </div>

      {/* Worker's Own Production Assignments */}
      {jobScope.myAssignments.length > 0 && (
        <Card className="p-5 space-y-4">
          <div className="gc-section-head">
            <div>
              <h2 className="text-sm font-semibold text-foreground">My Production Shifts &amp; Work Logs</h2>
              <p className="text-xs text-muted-foreground">
                Start your assignment, record attendance and productive hours, and document daily build progress.
              </p>
            </div>
          </div>

          <div className="space-y-4">
            {jobScope.myAssignments.map((asg) => {
              const { savedLogs, activeKey, draftKey, draft } = getContribDraft(asg.id, asg.progressPercent ?? job.progressPercent ?? 0)
              const allLogsForAsg = (job.contributions ?? []).filter(
                (c) => c.assignmentId === asg.id && normalizeEmail(c.crewEmail) === email,
              )
              const activeBlocker = getActiveCrewBlockersForEvent(order, [job]).find(
                (b) => b.assignmentId === asg.id,
              )
              const isLockedAsg = isClosed || asg.status === 'Completed' || asg.status === 'Submitted'

              return (
                <div key={asg.id} className="rounded-xl border border-line bg-elev/30 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-foreground">{asg.instructions || job.spec.name}</p>
                      <p className="text-xs text-muted-foreground">
                        Role: {asg.role === 'working-lead' ? 'Working Lead' : 'Crew'} · Progress: {asg.progressPercent ?? 0}%
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={statusTone(asg.status)}>{asg.status}</Badge>
                      {asg.status === 'Assigned' && !isClosed && (
                        <Button
                          type="button"
                          variant="outline"
                          icon={Play}
                          onClick={() => {
                            const res = startProductionWorkerAssignment(actor, {
                              jobId: job.id,
                              assignmentId: asg.id,
                            })
                            notifyGroundCrewResult(notify, res, 'Production assignment started.')
                          }}
                        >
                          Start Production Assignment
                        </Button>
                      )}
                    </div>
                  </div>

                  {!isLockedAsg && (
                    <div className="space-y-3 border-t border-line pt-3">
                      {savedLogs.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-muted-foreground">Edit entry:</span>
                          {savedLogs.map((l) => (
                            <button
                              key={l.id}
                              type="button"
                              onClick={() => setSelectedEntryByAsg((p) => ({ ...p, [asg.id]: l.id }))}
                              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${activeKey === l.id ? 'border-fg bg-invert text-invert-fg' : 'border-line text-muted-foreground'}`}
                            >
                              {l.manilaDate} ({l.status})
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() => setSelectedEntryByAsg((p) => ({ ...p, [asg.id]: '__new__' }))}
                            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${activeKey === '__new__' ? 'border-fg bg-invert text-invert-fg' : 'border-line text-muted-foreground'}`}
                          >
                            + New log
                          </button>
                        </div>
                      )}

                      <div className="grid gap-3 sm:grid-cols-4">
                        <Field label="Manila Date">
                          <Input
                            type="date"
                            value={draft.manilaDate}
                            onChange={(e) => updateContribDraft(draftKey, { manilaDate: e.target.value }, draft)}
                          />
                        </Field>
                        <Field label="Attendance">
                          <select
                            aria-label="Attendance status"
                            className="h-10 w-full rounded-md border border-line bg-elev px-3 text-sm text-foreground"
                            value={draft.attendance}
                            onChange={(e) =>
                              updateContribDraft(
                                draftKey,
                                { attendance: e.target.value as ContributionDraft['attendance'] },
                                draft,
                              )
                            }
                          >
                            <option value="Present">Present</option>
                            <option value="Partial">Partial</option>
                            <option value="Absent">Absent</option>
                          </select>
                        </Field>
                        <Field label="Hours">
                          <Input
                            type="number"
                            min={0}
                            step="0.5"
                            value={draft.hours}
                            onChange={(e) => updateContribDraft(draftKey, { hours: e.target.value }, draft)}
                          />
                        </Field>
                        <Field label="Progress (%)">
                          <Input
                            type="number"
                            min={0}
                            max={100}
                            value={draft.progress}
                            onChange={(e) => updateContribDraft(draftKey, { progress: e.target.value }, draft)}
                          />
                        </Field>
                      </div>

                      <Field label="Contribution summary">
                        <textarea
                          className={textareaCls}
                          rows={2}
                          value={draft.summary}
                          onChange={(e) => updateContribDraft(draftKey, { summary: e.target.value }, draft)}
                          placeholder="Describe build tasks completed today…"
                        />
                      </Field>

                      <Field label="Blocker reason (optional)">
                        <div className="space-y-2">
                          <Input
                            aria-label="Blocker reason (optional)"
                            value={draft.blockerReason}
                            onChange={(e) =>
                              updateContribDraft(
                                draftKey,
                                { blockerReason: e.target.value, blockerTouched: true },
                                draft,
                              )
                            }
                            placeholder="Report missing materials, tool issues, or blockers…"
                          />
                          {activeBlocker && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/[0.06] px-3 py-2 text-xs">
                              <span className="text-danger">
                                Active blocker in Warehouse: <strong>{activeBlocker.reason}</strong>
                              </span>
                              <Button
                                type="button"
                                variant="outline"
                                className="h-7 px-2.5 text-[11px]"
                                onClick={() => {
                                  const res = recordWorkerContributionAndHours(actor, {
                                    contributionId: draft.draftLogId,
                                    eventId: order.eventId,
                                    jobId: job.id,
                                    assignmentId: asg.id,
                                    manilaDate: draft.manilaDate,
                                    attendance: draft.attendance,
                                    actualProductiveHours: Number(draft.hours),
                                    progressPercent: Number(draft.progress),
                                    contributionSummary: draft.summary.trim() || 'Blocker cleared.',
                                    blockerReason: '',
                                    photoUrls: draft.photoUrl ? [draft.photoUrl] : [],
                                    markContributionSubmitted: false,
                                  })
                                  if (notifyGroundCrewResult(notify, res, 'Blocker cleared.')) {
                                    updateContribDraft(
                                      draftKey,
                                      { blockerReason: '', blockerTouched: false },
                                      draft,
                                    )
                                  }
                                }}
                              >
                                Clear blocker
                              </Button>
                            </div>
                          )}
                        </div>
                      </Field>

                      <ProofUploadField
                        label="Progress photo (optional)"
                        value={draft.photoUrl}
                        allowClear
                        onChange={(val) => updateContribDraft(draftKey, { photoUrl: val }, draft)}
                      />

                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            const res = recordWorkerContributionAndHours(actor, {
                              contributionId: draft.draftLogId,
                              eventId: order.eventId,
                              jobId: job.id,
                              assignmentId: asg.id,
                              manilaDate: draft.manilaDate,
                              attendance: draft.attendance,
                              actualProductiveHours: Number(draft.hours),
                              progressPercent: Number(draft.progress),
                              contributionSummary: draft.summary,
                              ...(draft.blockerTouched ? { blockerReason: draft.blockerReason } : {}),
                              photoUrls: draft.photoUrl ? [draft.photoUrl] : [],
                              markContributionSubmitted: false,
                            })
                            if (notifyGroundCrewResult(notify, res, 'Progress draft saved.')) {
                              updateContribDraft(draftKey, { blockerTouched: false }, draft)
                            }
                          }}
                        >
                          Save Daily Hours &amp; Contribution
                        </Button>
                        <Button
                          type="button"
                          icon={Send}
                          onClick={() => {
                            const res = recordWorkerContributionAndHours(actor, {
                              contributionId: draft.draftLogId,
                              eventId: order.eventId,
                              jobId: job.id,
                              assignmentId: asg.id,
                              manilaDate: draft.manilaDate,
                              attendance: draft.attendance,
                              actualProductiveHours: Number(draft.hours),
                              progressPercent: Number(draft.progress),
                              contributionSummary: draft.summary,
                              ...(draft.blockerTouched ? { blockerReason: draft.blockerReason } : {}),
                              photoUrls: draft.photoUrl ? [draft.photoUrl] : [],
                              markContributionSubmitted: true,
                            })
                            if (notifyGroundCrewResult(notify, res, 'Production contribution submitted.')) {
                              updateContribDraft(draftKey, { blockerTouched: false }, draft)
                            }
                          }}
                        >
                          Submit My Contribution
                        </Button>
                      </div>
                    </div>
                  )}

                  {allLogsForAsg.length > 0 && (
                    <div className="border-t border-line pt-3 space-y-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Recorded logs</p>
                      {allLogsForAsg.map((log) => (
                        <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="text-foreground">
                            {log.manilaDate} · {log.attendance} ({log.actualProductiveHours}h) — {log.contributionSummary || 'No note'}
                          </span>
                          <Badge tone={statusTone(log.status ?? 'Submitted')}>{log.status ?? 'Submitted'}</Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </Card>
      )}

      {/* Production Team Lead Daily Group Report */}
      {jobScope.canSubmitGroupReport && !isClosed && (
        <Card className="p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ClipboardList size={16} aria-hidden />
            <h2 className="text-sm font-semibold text-foreground">Production Lead Daily Group Report</h2>
          </div>
          <p className="text-xs text-muted-foreground">
            Submit one group build summary for {job.spec.name} without altering individual workers’ personal hours.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Manila Date">
              <Input type="date" value={groupDate} onChange={(e) => setGroupDate(e.target.value)} />
            </Field>
            <ProofUploadField
              label="Group Progress Photo"
              value={groupPhotoUrl}
              onChange={setGroupPhotoUrl}
            />
          </div>
          <Field label="Group Progress Summary">
            <textarea
              className={textareaCls}
              rows={2}
              value={groupSummary}
              onChange={(e) => setGroupSummary(e.target.value)}
              placeholder="Summarize team milestones and blockers for Warehouse…"
            />
          </Field>
          <Button
            type="button"
            variant="outline"
            icon={Send}
            onClick={() => {
              const res = submitDailyGroupProgressReport(actor, {
                eventId: order.eventId,
                jobId: job.id,
                manilaDate: groupDate,
                summary: groupSummary,
                photoUrls: groupPhotoUrl ? [groupPhotoUrl] : [],
              })
              if (notifyGroundCrewResult(notify, res, 'Group progress report submitted.')) {
                setGroupSummary('')
              }
            }}
          >
            Submit Group Daily Progress Report
          </Button>
          {(job.groupProgressReports ?? []).length > 0 && (
            <ul className="border-t border-line pt-3 space-y-1 text-xs text-muted-foreground">
              {(job.groupProgressReports ?? []).map((r) => (
                <li key={r.id}>
                  <strong className="text-foreground">{r.manilaDate}</strong> ({r.submittedByLeadName}): {r.summary}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {/* Evidence Upload & Finished-Work Verification Submission */}
      <Card className="p-5 space-y-4">
        <div className="gc-section-head">
          <div>
            <h2 className="text-sm font-semibold text-foreground">Build Evidence &amp; Verification Submission</h2>
            <p className="text-xs text-muted-foreground">
              Attach shift photos or submit the completed build ({job.spec.requestedQty} required) for Warehouse verification.
            </p>
          </div>
          {job.status === 'Ready to Load' && (
            <Badge tone="success">Approved Ready to Load</Badge>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Shift / Photo label">
            <Input
              value={shiftLabel}
              disabled={isClosed}
              onChange={(e) => setShiftLabel(e.target.value)}
            />
          </Field>
          <Field label={`Completed Quantity (Required: ${job.spec.requestedQty})`}>
            <Input
              aria-label="Completed Quantity"
              type="number"
              min={0}
              max={job.spec.requestedQty}
              disabled={isSubmissionLocked || !jobScope.canSubmitVerification}
              value={completedQty}
              onChange={(e) => setCompletedQty(e.target.value)}
            />
          </Field>
        </div>

        <ProofUploadField
          label="Evidence / Finished Build Photo"
          value={photoUrl}
          disabled={isClosed}
          onChange={setPhotoUrl}
        />

        <Field label="Work Summary / Notes">
          <textarea
            className={textareaCls}
            rows={2}
            disabled={isClosed}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Summarize completed fabrication work or corrections made…"
          />
        </Field>

        {!jobScope.canSubmitVerification && (
          <div className="flex items-start gap-2 rounded-lg border border-line bg-elev/50 px-3 py-2 text-xs text-muted-foreground">
            <Lock size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              {mode === 'group'
                ? `Only the Production Team Lead (${leadName}) for ${job.spec.name} can submit the finished job for Warehouse verification. You can still attach shift progress photos.`
                : `Only the designated lead or sole contributor can submit finished work for Warehouse verification.`}
            </span>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            icon={Camera}
            disabled={isClosed}
            onClick={() => {
              const res = submitAfterShiftWorkPhoto(actor, {
                eventId: order.eventId,
                shiftLabel,
                photoUrl,
                caption: summary || `Shift progress photo for ${job.spec.name}.`,
                isFabricationWork: true,
                fabricationJobId: job.id,
              })
              notifyGroundCrewResult(notify, res, 'Progress photo saved to Warehouse evidence log.')
            }}
          >
            Upload progress photo
          </Button>
          {jobScope.canSubmitVerification && (
            <Button
              type="button"
              icon={Send}
              disabled={isSubmissionLocked}
              onClick={() => {
                const res = submitProductionJobForVerification(actor, {
                  jobId: job.id,
                  completedQty: Number(completedQty),
                  photoUrls: photoUrl.trim() ? [photoUrl.trim()] : [],
                  summary,
                })
                notifyGroundCrewResult(
                  notify,
                  res,
                  `Submitted ${job.spec.name} for Warehouse verification.`,
                )
              }}
            >
              Submit Finished Job for Verification
            </Button>
          )}
        </div>

        {job.status === 'Ready to Load' && (
          <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 size={15} aria-hidden />
            <span>
              Approved <strong>Ready to Load</strong>
              {job.verifiedByName ? ` by ${job.verifiedByName}` : ''}
              {job.verifiedAt ? ` (${fmtStamp(job.verifiedAt)})` : ''}.
            </span>
          </div>
        )}

        {linkedPhotos.length > 0 && (
          <div className="border-t border-line pt-4 space-y-2">
            <p className="text-xs font-semibold text-muted-foreground">Submitted evidence ({linkedPhotos.length})</p>
            <ReferencePhotos
              photos={linkedPhotos.map((p) => ({
                id: p.id,
                url: p.photoUrl,
                label: `${p.shiftLabel} (${p.submittedByName})`,
              }))}
            />
          </div>
        )}
      </Card>
    </div>
  )
}
