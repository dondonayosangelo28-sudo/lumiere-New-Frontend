import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Check, CheckCircle2, Lock, Search, Users } from 'lucide-react'
import { Badge, Button, Card, Input } from '../../components/ui/ui'
import {
  getAvailableGroundCrewAccounts,
  saveLeadAttendanceRoster,
  useOperationsStore,
  type OpsActor,
} from '../../operations/store'
import { getValidApprovedLeaves } from '../warehouse/modules/crewSchedulingUtils'
import {
  formatLongDateKey,
  getManilaTodayKey,
  getOnsiteRosterForEvent,
  getProductionRosterForJob,
  isProductionLeadForJob,
  normalizeEmail,
  notifyGroundCrewResult,
  useGroundCrewNotify,
  type EventScopeInfo,
} from './ground-crew-model'

export default function AttendanceView({
  actor,
  eventScope,
  workGroup,
  jobId,
  initialDate,
  onBack,
}: {
  actor: OpsActor
  eventScope: EventScopeInfo
  workGroup: 'Production' | 'Onsite'
  jobId?: string
  initialDate?: string
  onBack: () => void
}) {
  const state = useOperationsStore()
  const notify = useGroundCrewNotify()
  const todayKey = getManilaTodayKey()
  const [dateKey, setDateKey] = useState(() => initialDate || eventScope.eventStartDate || todayKey)
  const [search, setSearch] = useState('')
  const [draftMarks, setDraftMarks] = useState<Record<string, boolean>>({})

  const { order } = eventScope
  const email = normalizeEmail(actor.email)
  const targetJob =
    workGroup === 'Production'
      ? state.fabricationJobs.find((j) => j.id === jobId && j.eventId === order.eventId) ??
        eventScope.assignedJobs[0]?.job
      : undefined

  const canEdit =
    !order.warehouseClosed &&
    (workGroup === 'Production'
      ? Boolean(targetJob && isProductionLeadForJob(targetJob, email))
      : normalizeEmail(order.teamLeadEmail) === email)

  const roster = useMemo(() => {
    if (workGroup === 'Production' && targetJob) {
      return getProductionRosterForJob(targetJob, order)
    }
    return getOnsiteRosterForEvent(order)
  }, [order, targetJob, workGroup])

  const existingLogs = useMemo(() => {
    const list =
      workGroup === 'Production' && targetJob
        ? targetJob.contributions ?? []
        : order.eventContributions ?? []
    const byEmail = new Map<string, (typeof list)[number]>()
    for (const log of list) {
      if (log.manilaDate === dateKey) {
        byEmail.set(normalizeEmail(log.crewEmail), log)
      }
    }
    return byEmail
  }, [dateKey, order.eventContributions, targetJob, workGroup])

  const availableCrew = useMemo(() => getAvailableGroundCrewAccounts(), [])
  const approvedLeaves = useMemo(
    () => getValidApprovedLeaves(state.leaveLetters, availableCrew),
    [availableCrew, state.leaveLetters],
  )

  useEffect(() => {
    setDraftMarks({})
  }, [dateKey, workGroup, targetJob?.id, order.eventId])

  const filteredRoster = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return roster
    return roster.filter(
      (r) => r.crewName.toLowerCase().includes(q) || r.crewEmail.toLowerCase().includes(q),
    )
  }, [roster, search])

  const isMemberPresent = (memberEmail: string) => {
    if (memberEmail in draftMarks) return Boolean(draftMarks[memberEmail])
    const log = existingLogs.get(memberEmail)
    if (log) return log.attendance !== 'Absent'
    return true
  }

  const presentCount = roster.filter((r) => isMemberPresent(r.crewEmail)).length
  const subtitleTarget =
    workGroup === 'Production' && targetJob
      ? `${order.eventTitle} · ${targetJob.spec.name}`
      : `${order.eventTitle} · Onsite Crew`

  const handleSave = () => {
    if (!canEdit) {
      notify(
        workGroup === 'Production'
          ? `Only the Production Team Lead for ${targetJob?.spec.name || 'this job'} can save attendance.`
          : `Only the Onsite Event Lead for ${order.eventTitle} can save attendance.`,
      )
      return
    }
    const res = saveLeadAttendanceRoster(actor, {
      eventId: order.eventId,
      workGroup,
      jobId: targetJob?.id,
      manilaDate: dateKey,
      entries: roster.map((r) => ({
        crewEmail: r.crewEmail,
        crewName: r.crewName,
        present: isMemberPresent(r.crewEmail),
      })),
    })
    notifyGroundCrewResult(
      notify,
      res,
      res.ok ? `Saved ${workGroup} attendance (${res.updatedCount} crew) for ${dateKey}.` : 'Failed to save attendance.',
    )
  }

  return (
    <div className="gc-page">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft size={14} aria-hidden />
            <span>Back</span>
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              {workGroup} Attendance
            </h1>
            <Badge tone={canEdit ? 'info' : 'neutral'}>
              {workGroup === 'Production' ? 'Production Team Lead' : 'Onsite Event Lead'}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">{subtitleTarget}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Attendance date"
            type="date"
            value={dateKey}
            onChange={(e) => setDateKey(e.target.value)}
            className="w-40"
          />
          <Button type="button" variant="outline" onClick={() => setDateKey(todayKey)}>
            Today
          </Button>
        </div>
      </div>

      {!canEdit && (
        <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/50 px-3.5 py-2.5 text-xs text-muted-foreground">
          <Lock size={14} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            {order.warehouseClosed
              ? 'Warehouse accountability is closed for this event.'
              : workGroup === 'Production'
                ? `View-only: Only the assigned Production Team Lead (${targetJob?.productionLeadName || 'Unassigned'}) for ${targetJob?.spec.name || 'this job'} can save attendance.`
                : `View-only: Only the assigned Onsite Event Lead (${order.teamLeadName || 'Unassigned'}) for ${order.eventTitle} can save attendance.`}
          </span>
        </div>
      )}

      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[200px] flex-1 max-w-sm">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              aria-label="Search roster"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search crew member…"
              className="pl-8"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Users size={14} aria-hidden />
              <strong className="text-foreground">{presentCount}</strong> / {roster.length} present · {formatLongDateKey(dateKey)}
            </span>
            {canEdit && roster.length > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const next: Record<string, boolean> = {}
                  for (const r of roster) next[r.crewEmail] = true
                  setDraftMarks(next)
                }}
              >
                Mark all present
              </Button>
            )}
          </div>
        </div>

        {filteredRoster.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            {roster.length === 0 ? 'No crew members assigned to this roster yet.' : 'No matching crew members.'}
          </p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {filteredRoster.map((member) => {
              const present = isMemberPresent(member.crewEmail)
              const existingLog = existingLogs.get(member.crewEmail)
              const onLeave = approvedLeaves.find(
                (l) =>
                  l.crewEmail === member.crewEmail &&
                  l.startDate <= dateKey &&
                  l.endDate >= dateKey,
              )
              const lockedByManager = Boolean(existingLog?.enteredByManager)
              const rowDisabled = !canEdit || lockedByManager

              return (
                <li key={member.crewEmail} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-foreground">{member.crewName}</p>
                      <Badge tone="neutral">{member.role}</Badge>
                      {onLeave && <Badge tone="warning">Approved leave</Badge>}
                      {existingLog?.status === 'Sent back' && (
                        <Badge tone="danger">Sent back</Badge>
                      )}
                      {lockedByManager && (
                        <Badge tone="info">Entered by Warehouse</Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">{member.crewEmail}</p>
                    {existingLog?.sendBackReason && (
                      <p className="mt-1 text-xs text-danger">Reason: {existingLog.sendBackReason}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={rowDisabled}
                      aria-pressed={present}
                      onClick={() =>
                        setDraftMarks((prev) => ({
                          ...prev,
                          [member.crewEmail]: !present,
                        }))
                      }
                      className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors disabled:opacity-50 ${
                        present
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {present && <Check size={13} aria-hidden />}
                      <span>{present ? 'Present' : 'Absent'}</span>
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-xs text-muted-foreground">
            Saved attendance syncs immediately with Warehouse Crew &amp; Scheduling.
          </span>
          {canEdit && (
            <Button type="button" icon={CheckCircle2} disabled={roster.length === 0} onClick={handleSave}>
              Save attendance
            </Button>
          )}
        </div>
      </Card>
    </div>
  )
}
