import { useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  ChevronRight,
  ClipboardCheck,
  Hammer,
  MapPin,
  Search,
  Users,
} from 'lucide-react'
import { Badge, Button, Card, Input } from '../../components/ui/ui'
import type { Account } from '../../auth/store'
import { OperationsPersistenceBanner } from '../../operations/OperationsPersistenceBanner'
import { useOperationsStore, type OperationsNavigationContext, type OpsActor } from '../../operations/store'
import {
  formatDateRangeKeys,
  formatShortDateKey,
  getGroundCrewWorkspaceData,
  type EventScopeInfo,
  type OnsiteStageKey,
} from './ground-crew-model'

function greetingLabel() {
  const h = new Date().getHours()
  if (h < 12) return 'Good morning'
  if (h < 18) return 'Good afternoon'
  return 'Good evening'
}

function nextOnsiteStage(es: EventScopeInfo): { stage: OnsiteStageKey; label: string } {
  if (!es.stageStatus.loadingDone) return { stage: 'loading', label: 'Dispatch Loading' }
  if (!es.stageStatus.arrivalDone) return { stage: 'arrival', label: 'Venue Arrival' }
  if (!es.stageStatus.pulloutDone) return { stage: 'pullout', label: 'Post-Event Pull-Out' }
  return { stage: 'return-audit', label: 'Warehouse Return Audit' }
}

export default function HomeView({
  account,
  actor,
  onNavigate,
}: {
  account: Account
  actor: OpsActor
  onNavigate: (route: string, ctx?: string | Partial<OperationsNavigationContext>) => void
}) {
  const state = useOperationsStore()
  const [search, setSearch] = useState('')
  const {
    eventScopes,
    allAssignedJobs,
    capabilitySummary,
    todayKey,
    calendarByDate,
    notifications,
  } = getGroundCrewWorkspaceData(state, actor.email)

  const todayEntries = calendarByDate.get(todayKey) ?? []
  const q = search.trim().toLowerCase()

  const filteredJobs = q
    ? allAssignedJobs.filter(
        (js) =>
          js.job.spec.name.toLowerCase().includes(q) ||
          js.order.eventTitle.toLowerCase().includes(q),
      )
    : allAssignedJobs

  const onsiteScopes = eventScopes.filter((es) => es.hasOnsite)
  const filteredOnsite = q
    ? onsiteScopes.filter(
        (es) =>
          es.order.eventTitle.toLowerCase().includes(q) ||
          es.order.venue.toLowerCase().includes(q),
      )
    : onsiteScopes

  const urgentAlerts = notifications.filter((n) => n.tone === 'warning' || n.tone === 'danger').slice(0, 3)

  return (
    <div className="gc-page">
      <OperationsPersistenceBanner />

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              {greetingLabel()}, {account.firstName}
            </h1>
            <Badge tone={eventScopes.length > 0 ? 'info' : 'neutral'}>
              {capabilitySummary.label}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {eventScopes.length > 0
              ? `${eventScopes.length} assigned event(s) · Today is ${formatShortDateKey(todayKey)}`
              : 'Your assigned production jobs and onsite events will appear here when scheduled by Warehouse.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            icon={CalendarDays}
            onClick={() => onNavigate('module-calendar')}
          >
            Calendar &amp; Leave
          </Button>
          {eventScopes.length > 0 && (
            <Button
              type="button"
              icon={ArrowRight}
              onClick={() => onNavigate('module-events', { groundCrewOperation: 'overview' })}
            >
              All Events
            </Button>
          )}
        </div>
      </div>

      {/* Attention Banner for Corrections or Sent-back Attendance */}
      {urgentAlerts.length > 0 && (
        <Card className="border-amber-500/40 bg-amber-500/10 p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
            <AlertTriangle size={15} aria-hidden />
            <span>Action needed ({urgentAlerts.length})</span>
          </div>
          <div className="divide-y divide-amber-500/20">
            {urgentAlerts.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0 text-xs">
                <div className="min-w-0">
                  <p className="font-semibold text-foreground">{item.title}</p>
                  <p className="text-muted-foreground truncate">{item.detail}</p>
                </div>
                {item.actionTarget && (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-7 px-2.5 text-[11px]"
                    onClick={() =>
                      onNavigate(item.actionTarget!.route, {
                        eventId: item.actionTarget!.eventId,
                        jobId: item.actionTarget!.jobId,
                        groundCrewOperation:
                          item.actionTarget!.op === 'arrival'
                            ? 'venue-arrival'
                            : item.actionTarget!.op,
                      })
                    }
                  >
                    Review
                  </Button>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Search when user has multiple assignments */}
      {eventScopes.length > 0 && (
        <div className="relative max-w-md">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            aria-label="Search assigned work"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search events, venues, or builds…"
            className="pl-9"
          />
        </div>
      )}

      {/* Unassigned State */}
      {eventScopes.length === 0 ? (
        <Card className="p-8 text-center space-y-3">
          <p className="text-base font-semibold text-foreground">No assigned events or scheduled work yet</p>
          <p className="mx-auto max-w-lg text-sm text-muted-foreground">
            You do not have any Production jobs or Onsite event shifts assigned to{' '}
            <strong className="text-foreground">{actor.email}</strong> yet. You can still review your schedule or submit leave requests from Calendar.
          </p>
          <div className="flex justify-center gap-2 pt-1">
            <Button type="button" variant="outline" icon={CalendarDays} onClick={() => onNavigate('module-calendar')}>
              Open Calendar
            </Button>
          </div>
        </Card>
      ) : (
        <>
          {/* Today's Schedule */}
          <Card className="p-5 space-y-3">
            <div className="gc-section-head">
              <div>
                <h2 className="text-sm font-semibold text-foreground">
                  Today ({formatShortDateKey(todayKey)})
                </h2>
                <p className="text-xs text-muted-foreground">
                  {todayEntries.length > 0
                    ? `${todayEntries.length} scheduled item(s) today in Asia/Manila`
                    : 'No shifts scheduled for today.'}
                </p>
              </div>
            </div>
            {todayEntries.length > 0 && (
              <div className="divide-y divide-line border-t border-line">
                {todayEntries.map((entry) => (
                  <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={entry.kind === 'Leave' ? 'warning' : 'info'}>{entry.kind}</Badge>
                        <span className="font-semibold text-foreground">{entry.title}</span>
                      </div>
                      <p className="mt-0.5 text-muted-foreground">
                        {entry.subtitle}{entry.timeLabel ? ` · ${entry.timeLabel}` : ''}
                      </p>
                    </div>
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
                        Open
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Production Work Section */}
          {allAssignedJobs.length > 0 && (
            <Card className="p-5 space-y-3">
              <div className="gc-section-head">
                <div className="flex items-center gap-2">
                  <Hammer size={16} aria-hidden />
                  <h2 className="text-base font-semibold text-foreground">
                    Production Builds ({filteredJobs.length})
                  </h2>
                </div>
              </div>

              {filteredJobs.length === 0 ? (
                <p className="text-xs text-muted-foreground">No production builds match “{search}”.</p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {filteredJobs.map((js) => (
                    <div
                      key={js.job.id}
                      className="flex flex-col justify-between gap-3 rounded-xl border border-line bg-elev/25 p-4"
                    >
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              onNavigate('module-events', {
                                eventId: js.order.eventId,
                                jobId: js.job.id,
                                groundCrewOperation: 'evidence',
                              })
                            }
                            className="text-left text-sm font-semibold text-foreground hover:underline"
                          >
                            {js.job.spec.name}
                          </button>
                          <Badge
                            tone={
                              js.job.status === 'Ready to Load'
                                ? 'success'
                                : js.job.status === 'Awaiting Verification'
                                  ? 'info'
                                  : js.job.status === 'Needs Correction'
                                    ? 'danger'
                                    : 'warning'
                            }
                          >
                            {js.job.status}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {js.order.eventTitle} · Qty {js.job.spec.requestedQty} · {js.roleLabel}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        {js.isProductionLead ? (
                          <Button
                            type="button"
                            variant="outline"
                            icon={Users}
                            className="h-8 px-2.5 text-xs"
                            onClick={() =>
                              onNavigate('module-events', {
                                eventId: js.order.eventId,
                                jobId: js.job.id,
                                workGroup: 'Production',
                                groundCrewOperation: 'attendance',
                              })
                            }
                          >
                            Attendance
                          </Button>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">Progress: {js.job.progressPercent}%</span>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          className="h-8 px-2.5 text-xs"
                          onClick={() =>
                            onNavigate('module-events', {
                              eventId: js.order.eventId,
                              jobId: js.job.id,
                              groundCrewOperation: 'evidence',
                            })
                          }
                        >
                          Open build
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}

          {/* Onsite Events Section */}
          {onsiteScopes.length > 0 && (
            <Card className="p-5 space-y-3">
              <div className="gc-section-head">
                <div className="flex items-center gap-2">
                  <ClipboardCheck size={16} aria-hidden />
                  <h2 className="text-base font-semibold text-foreground">
                    Onsite Events ({filteredOnsite.length})
                  </h2>
                </div>
              </div>

              {filteredOnsite.length === 0 ? (
                <p className="text-xs text-muted-foreground">No onsite events match “{search}”.</p>
              ) : (
                <div className="divide-y divide-line border-t border-line">
                  {filteredOnsite.map((es) => {
                    const next = nextOnsiteStage(es)
                    const doneCount = [
                      es.stageStatus.loadingDone,
                      es.stageStatus.arrivalDone,
                      es.stageStatus.pulloutDone,
                      es.stageStatus.returnChecklistDone,
                    ].filter(Boolean).length

                    return (
                      <div key={es.order.eventId} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                        <div className="min-w-0 space-y-1 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                onNavigate('module-events', {
                                  eventId: es.order.eventId,
                                  groundCrewOperation: 'event',
                                })
                              }
                              className="text-left text-sm font-semibold text-foreground hover:underline"
                            >
                              {es.order.eventTitle}
                            </button>
                            <Badge tone={es.isOnsiteLead ? 'info' : 'neutral'}>
                              {es.isOnsiteLead ? 'Onsite Event Lead' : 'Onsite Crew'}
                            </Badge>
                            {es.order.warehouseClosed && <Badge tone="success">Closed</Badge>}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            <MapPin size={11} className="mr-1 inline -mt-0.5" aria-hidden />
                            {es.order.venue} · {formatDateRangeKeys(es.eventStartDate, es.eventEndDate)} · {doneCount}/4 stages complete
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {es.isOnsiteLead && (
                            <Button
                              type="button"
                              variant="outline"
                              icon={Users}
                              className="h-8 px-2.5 text-xs"
                              onClick={() =>
                                onNavigate('module-events', {
                                  eventId: es.order.eventId,
                                  workGroup: 'Onsite',
                                  groundCrewOperation: 'attendance',
                                })
                              }
                            >
                              Attendance
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="outline"
                            className="h-8 px-2.5 text-xs"
                            onClick={() =>
                              onNavigate('module-events', {
                                eventId: es.order.eventId,
                                groundCrewOperation: next.stage === 'arrival' ? 'venue-arrival' : next.stage,
                              })
                            }
                          >
                            {next.label}
                          </Button>
                          <button
                            type="button"
                            aria-label={`Open ${es.order.eventTitle}`}
                            onClick={() =>
                              onNavigate('module-events', {
                                eventId: es.order.eventId,
                                groundCrewOperation: 'event',
                              })
                            }
                            className="grid size-8 place-items-center rounded-lg border border-line text-muted-foreground hover:border-fg/30 hover:text-foreground"
                          >
                            <ChevronRight size={15} aria-hidden />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </Card>
          )}
        </>
      )}
    </div>
  )
}
