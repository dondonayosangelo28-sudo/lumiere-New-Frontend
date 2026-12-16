import { useMemo, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { Badge, Button, Card, Field, Input } from '../../components/ui/ui'
import Modal from '../../components/overlay/Modal'
import { fmtStamp, textareaCls } from '../event-manager/shared'
import { submitLeaveLetter, useOperationsStore, type OperationsNavigationContext, type OpsActor } from '../../operations/store'
import {
  formatDateRangeKeys,
  formatLongDateKey,
  getGroundCrewWorkspaceData,
  getManilaTodayKey,
  notifyGroundCrewResult,
  useGroundCrewNotify,
} from './ground-crew-model'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

export default function CalendarView({
  actor,
  onNavigate,
}: {
  actor: OpsActor
  onNavigate: (route: string, ctx?: string | Partial<OperationsNavigationContext>) => void
}) {
  const state = useOperationsStore()
  const notify = useGroundCrewNotify()
  const todayKey = getManilaTodayKey()
  const [selectedDate, setSelectedDate] = useState(todayKey)
  const [viewMonth, setViewMonth] = useState(() => ({
    year: Number(todayKey.slice(0, 4)),
    month: Number(todayKey.slice(5, 7)) - 1,
  }))

  // Leave request modal
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [leaveStart, setLeaveStart] = useState(todayKey)
  const [leaveEnd, setLeaveEnd] = useState(todayKey)
  const [leaveReason, setLeaveReason] = useState('')

  const { calendarByDate, myLeaves } = getGroundCrewWorkspaceData(state, actor.email)

  const monthLabel = useMemo(() => {
    const d = new Date(Date.UTC(viewMonth.year, viewMonth.month, 1, 12))
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila',
      month: 'long',
      year: 'numeric',
    }).format(d)
  }, [viewMonth.month, viewMonth.year])

  const gridCells = useMemo(() => {
    const first = new Date(Date.UTC(viewMonth.year, viewMonth.month, 1, 12))
    const startDow = first.getUTCDay()
    const daysInMonth = new Date(Date.UTC(viewMonth.year, viewMonth.month + 1, 0, 12)).getUTCDate()
    const cells: { key: string; day: number | null }[] = []
    for (let i = 0; i < startDow; i += 1) cells.push({ key: `empty-${i}`, day: null })
    for (let day = 1; day <= daysInMonth; day += 1) {
      cells.push({
        key: `${viewMonth.year}-${pad2(viewMonth.month + 1)}-${pad2(day)}`,
        day,
      })
    }
    return cells
  }, [viewMonth.month, viewMonth.year])

  const shiftMonth = (delta: number) => {
    setViewMonth((prev) => {
      const m = prev.month + delta
      if (m < 0) return { year: prev.year - 1, month: 11 }
      if (m > 11) return { year: prev.year + 1, month: 0 }
      return { year: prev.year, month: m }
    })
  }

  const dayEntries = calendarByDate.get(selectedDate) ?? []

  return (
    <div className="gc-page">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Calendar</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Your scheduled shifts in Asia/Manila time and leave requests synced with Warehouse.
          </p>
        </div>
        <Button
          type="button"
          icon={Plus}
          onClick={() => {
            setLeaveStart(selectedDate || todayKey)
            setLeaveEnd(selectedDate || todayKey)
            setLeaveReason('')
            setLeaveOpen(true)
          }}
        >
          Request leave
        </Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* Month Grid */}
        <Card className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-foreground">{monthLabel}</h2>
            <div className="flex items-center gap-1.5">
              <Button type="button" variant="outline" className="h-8 px-2.5 text-xs" onClick={() => {
                setSelectedDate(todayKey)
                setViewMonth({ year: Number(todayKey.slice(0, 4)), month: Number(todayKey.slice(5, 7)) - 1 })
              }}>
                Today
              </Button>
              <button
                type="button"
                aria-label="Previous month"
                onClick={() => shiftMonth(-1)}
                className="grid size-8 place-items-center rounded-lg border border-line text-foreground hover:bg-elev"
              >
                <ChevronLeft size={15} aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Next month"
                onClick={() => shiftMonth(1)}
                className="grid size-8 place-items-center rounded-lg border border-line text-foreground hover:bg-elev"
              >
                <ChevronRight size={15} aria-hidden />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {WEEKDAYS.map((w) => (
              <div key={w} className="py-1">{w}</div>
            ))}
          </div>

          <div className="gc-cal-grid">
            {gridCells.map((cell) => {
              if (!cell.day) return <div key={cell.key} />
              const entries = calendarByDate.get(cell.key) ?? []
              const hasProd = entries.some((e) => e.kind === 'Production')
              const hasOnsite = entries.some((e) => e.kind === 'Onsite' || e.kind === 'Event')
              const hasLeave = entries.some((e) => e.kind === 'Leave')
              const isSelected = cell.key === selectedDate
              const isToday = cell.key === todayKey

              return (
                <button
                  key={cell.key}
                  type="button"
                  onClick={() => setSelectedDate(cell.key)}
                  aria-label={`${formatLongDateKey(cell.key)}${entries.length ? `, ${entries.length} item(s)` : ''}`}
                  aria-pressed={isSelected}
                  className={`gc-cal-cell ${isSelected ? 'is-selected' : ''} ${isToday ? 'is-today' : ''}`}
                >
                  <span>{cell.day}</span>
                  {entries.length > 0 && (
                    <span className="gc-cal-dots" aria-hidden="true">
                      {hasProd && <span className="gc-cal-dot bg-sky-500" />}
                      {hasOnsite && <span className="gc-cal-dot bg-emerald-500" />}
                      {hasLeave && <span className="gc-cal-dot bg-amber-500" />}
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-4 border-t border-line pt-3 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-sky-500" /> Production</span>
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-emerald-500" /> Onsite / Event</span>
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-amber-500" /> Leave</span>
          </div>
        </Card>

        {/* Selected Day Details */}
        <Card className="p-5 space-y-3">
          <div className="flex items-center gap-2">
            <CalendarDays size={16} aria-hidden />
            <h2 className="text-sm font-semibold text-foreground">{formatLongDateKey(selectedDate)}</h2>
          </div>

          {dayEntries.length === 0 ? (
            <p className="py-6 text-xs text-muted-foreground">No shifts or leave records on this day.</p>
          ) : (
            <div className="divide-y divide-line border-t border-line">
              {dayEntries.map((entry) => (
                <div key={entry.id} className="py-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <Badge tone={entry.kind === 'Leave' ? 'warning' : 'info'}>{entry.kind}</Badge>
                    {entry.hours !== undefined && entry.hours > 0 && (
                      <span className="text-muted-foreground tabular-nums">{entry.hours}h planned</span>
                    )}
                  </div>
                  <p className="font-semibold text-foreground">{entry.title}</p>
                  <p className="text-muted-foreground">{entry.subtitle}</p>
                  {entry.timeLabel && <p className="text-muted-foreground">{entry.timeLabel}</p>}
                  {entry.eventId && (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-7 px-2.5 text-[11px]"
                      onClick={() =>
                        onNavigate('module-events', {
                          eventId: entry.eventId,
                          jobId: entry.jobId,
                          groundCrewOperation: entry.jobId ? 'evidence' : 'event',
                        })
                      }
                    >
                      Open in Events
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Leave Request History */}
      <Card className="p-5 space-y-3">
        <h2 className="text-sm font-semibold text-foreground">My Leave Requests ({myLeaves.length})</h2>
        {myLeaves.length === 0 ? (
          <p className="text-xs text-muted-foreground">No leave requests submitted yet.</p>
        ) : (
          <div className="divide-y divide-line border-t border-line">
            {myLeaves.map((leave) => {
              const displayStatus = leave.status === 'Waiting for checking' ? 'Pending review' : leave.status
              return (
                <div key={leave.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-foreground">
                        {formatDateRangeKeys(leave.requestedStart, leave.requestedEnd)}
                      </span>
                      <Badge
                        tone={
                          leave.status === 'Approved'
                            ? 'success'
                            : leave.status === 'Declined'
                              ? 'danger'
                              : 'warning'
                        }
                      >
                        {displayStatus}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">{leave.message}</p>
                    {leave.decisionNote && (
                      <p className="text-foreground">Reviewer note: {leave.decisionNote}</p>
                    )}
                    <p className="text-[11px] text-muted-foreground">Submitted {fmtStamp(leave.submittedAt)}</p>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Card>

      {/* Request Leave Modal */}
      <Modal open={leaveOpen} onClose={() => setLeaveOpen(false)} title="Request leave" panelClassName="max-w-md">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Start date">
              <Input
                aria-label="Leave start date"
                type="date"
                value={leaveStart}
                onChange={(e) => setLeaveStart(e.target.value)}
              />
            </Field>
            <Field label="End date">
              <Input
                aria-label="Leave end date"
                type="date"
                value={leaveEnd}
                onChange={(e) => setLeaveEnd(e.target.value)}
              />
            </Field>
          </div>
          <Field label="Reason">
            <textarea
              className={textareaCls}
              rows={3}
              value={leaveReason}
              onChange={(e) => setLeaveReason(e.target.value)}
              placeholder="Explain why you need leave on these dates…"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setLeaveOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => {
                const res = submitLeaveLetter(actor, {
                  requestedStart: leaveStart,
                  requestedEnd: leaveEnd,
                  message: leaveReason,
                })
                if (notifyGroundCrewResult(notify, res, 'Leave request sent to Warehouse for review.')) {
                  setLeaveOpen(false)
                }
              }}
            >
              Submit leave request
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
