import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Hammer,
  MapPin,
  PackageCheck,
  Truck,
  Users,
  Warehouse,
} from 'lucide-react'
import { Badge, Button, Card } from '../../components/ui/ui'
import { getPostEventPullOutReadiness, useOperationsStore, type OpsActor } from '../../operations/store'
import {
  formatDateRangeKeys,
  formatManilaTimeRange,
  getManilaTodayKey,
  type EventScopeInfo,
  type OnsiteStageKey,
} from './ground-crew-model'

function stageStateBadge(done: boolean, lockedHint?: string): { text: string; tone: 'success' | 'warning' | 'neutral' } {
  if (done) return { text: 'Completed', tone: 'success' }
  if (lockedHint) return { text: lockedHint, tone: 'neutral' }
  return { text: 'Open', tone: 'warning' }
}

export default function EventDetailView({
  actor,
  eventScope,
  onBack,
  onOpenAsset,
  onOpenStage,
  onOpenAttendance,
}: {
  actor: OpsActor
  eventScope: EventScopeInfo
  onBack: () => void
  onOpenAsset: (jobId: string) => void
  onOpenStage: (stage: OnsiteStageKey) => void
  onOpenAttendance: (workGroup: 'Production' | 'Onsite', jobId?: string) => void
}) {
  const state = useOperationsStore()
  const { order, assignedJobs, hasProduction, hasOnsite, isOnsiteLead, stageStatus } = eventScope
  const eventIncidents = state.incidentReports.filter((r) => r.eventId === order.eventId)
  const unresolvedIncidents = eventIncidents.filter((r) => r.resolutionStatus !== 'Resolved')
  const todayKey = getManilaTodayKey()
  const pullOutReadiness = getPostEventPullOutReadiness(order)
  void actor

  const roleBadges: string[] = []
  if (eventScope.isProductionLeadOnAnyJob) roleBadges.push('Production Team Lead')
  else if (hasProduction) roleBadges.push('Production Crew')
  if (isOnsiteLead) roleBadges.push('Onsite Event Lead')
  else if (hasOnsite) roleBadges.push('Onsite Crew')

  const stageCards: {
    key: OnsiteStageKey
    step: number
    title: string
    summary: string
    icon: typeof Truck
    done: boolean
    badge: { text: string; tone: 'success' | 'warning' | 'neutral' }
  }[] = [
    {
      key: 'loading',
      step: 1,
      title: 'Dispatch Loading',
      summary: order.outboundDeparture
        ? `Departed (${order.outboundDeparture.vehiclePlate})`
        : order.loadingChecklist
          ? 'Checklist submitted · Confirm departure'
          : 'Count manifest & confirm departure',
      icon: Truck,
      done: stageStatus.loadingDone,
      badge: stageStateBadge(stageStatus.loadingDone),
    },
    {
      key: 'arrival',
      step: 2,
      title: 'Venue Arrival',
      summary: order.venueArrival
        ? `Confirmed at ${order.venue}`
        : !stageStatus.departedWarehouse
          ? 'Waiting on outbound departure'
          : 'Confirm arrival photo & check venue rentals',
      icon: MapPin,
      done: stageStatus.arrivalDone,
      badge: stageStateBadge(
        stageStatus.arrivalDone,
        !stageStatus.departedWarehouse ? 'Awaiting departure' : undefined,
      ),
    },
    {
      key: 'pullout',
      step: 3,
      title: 'Post-Event Pull-Out',
      summary: order.postEventPullOut
        ? 'Venue pull-out departure confirmed'
        : !pullOutReadiness.venueArrivalRecorded
          ? 'Requires Venue Arrival confirmation'
          : !pullOutReadiness.eventEndPassed
            ? 'Unlocks after scheduled event end time'
            : 'Confirm departure from venue & rental handback',
      icon: PackageCheck,
      done: stageStatus.pulloutDone,
      badge: stageStateBadge(
        stageStatus.pulloutDone,
        !pullOutReadiness.venueArrivalRecorded
          ? 'After arrival'
          : !pullOutReadiness.eventEndPassed
            ? 'Before event end'
            : undefined,
      ),
    },
    {
      key: 'return-audit',
      step: 4,
      title: 'Warehouse Return Audit',
      summary: order.returnChecklist
        ? 'Final return checklist submitted'
        : order.warehouseArrival
          ? 'At Warehouse · Complete physical return count'
          : 'Confirm Warehouse arrival photo & count returns',
      icon: Warehouse,
      done: stageStatus.returnChecklistDone,
      badge: stageStateBadge(
        stageStatus.returnChecklistDone,
        !stageStatus.arrivalDone && !order.warehouseArrival ? 'Pending return' : undefined,
      ),
    },
  ]

  return (
    <div className="gc-page">
      {/* Header */}
      <div className="space-y-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={14} aria-hidden />
          <span>Back to Events</span>
        </button>

        <Card className="p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-foreground">{order.eventTitle}</h1>
                {order.warehouseClosed && <Badge tone="success">Warehouse Closed</Badge>}
              </div>
              <p className="text-xs text-muted-foreground">
                <MapPin size={12} className="mr-1 inline -mt-0.5" aria-hidden />
                {order.venue} ·{' '}
                <CalendarDays size={12} className="mx-1 inline -mt-0.5" aria-hidden />
                {formatDateRangeKeys(eventScope.eventStartDate, eventScope.eventEndDate)} ({formatManilaTimeRange(order.startDateTime, order.endDateTime)})
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {roleBadges.map((b) => (
                <Badge key={b} tone={b.includes('Lead') ? 'info' : 'neutral'}>
                  {b}
                </Badge>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 border-t border-line pt-3 text-xs text-muted-foreground">
            <span>Client: <strong className="text-foreground">{order.clientName}</strong></span>
            <span>Theme: <strong className="text-foreground">{order.theme}</strong></span>
            <span>Onsite Lead: <strong className="text-foreground">{order.teamLeadName || 'Unassigned'}</strong></span>
            {eventIncidents.length > 0 && (
              <span className={unresolvedIncidents.length > 0 ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-emerald-600 dark:text-emerald-400 font-medium'}>
                <AlertTriangle size={12} className="mr-1 inline -mt-0.5" aria-hidden />
                {unresolvedIncidents.length > 0
                  ? `${unresolvedIncidents.length} open incident(s) in Damage & Missing`
                  : `${eventIncidents.length} incident(s) resolved in Damage & Missing`}
              </span>
            )}
          </div>
        </Card>
      </div>

      {/* Production Section */}
      {hasProduction && (
        <Card className="p-5 space-y-3">
          <div className="gc-section-head">
            <div className="flex items-center gap-2">
              <Hammer size={16} aria-hidden />
              <h2 className="text-base font-semibold text-foreground">
                Production Builds ({assignedJobs.length})
              </h2>
            </div>
          </div>

          <div className="divide-y divide-line border-t border-line">
            {assignedJobs.map((js) => (
              <div
                key={js.job.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <button
                  type="button"
                  onClick={() => onOpenAsset(js.job.id)}
                  className="min-w-0 flex-1 text-left group focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-foreground group-hover:underline">
                      {js.job.spec.name}
                    </span>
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
                    <Badge tone={js.isProductionLead ? 'info' : 'neutral'}>{js.roleLabel}</Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Qty {js.job.spec.requestedQty} · {js.job.spec.dimensions} · Progress {js.job.progressPercent}%
                  </p>
                </button>

                <div className="flex items-center gap-2">
                  {js.isProductionLead && (
                    <Button
                      type="button"
                      variant="outline"
                      icon={Users}
                      onClick={() => onOpenAttendance('Production', js.job.id)}
                    >
                      Attendance
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onOpenAsset(js.job.id)}
                  >
                    Open build
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Onsite Operations Section */}
      {hasOnsite && (
        <Card className="p-5 space-y-4">
          <div className="gc-section-head">
            <div className="flex items-center gap-2">
              <ClipboardCheck size={16} aria-hidden />
              <div>
                <h2 className="text-base font-semibold text-foreground">Onsite Event Operations</h2>
                <p className="text-xs text-muted-foreground">
                  {eventScope.isRosterOnly
                    ? 'Roster Member — No Scheduled Assignments Yet: You are on the active event roster. Onsite stage details update once shifts and dispatch progress.'
                    : 'Progress through dispatch loading, venue arrival, post-event pull-out, and separate Warehouse return audit.'}
                </p>
              </div>
            </div>

            {isOnsiteLead && (
              <Button
                type="button"
                variant="outline"
                icon={Users}
                onClick={() => onOpenAttendance('Onsite')}
              >
                Onsite attendance ({todayKey.slice(5)})
              </Button>
            )}
          </div>

          <div className="gc-stage-progress" aria-label="Onsite stages progress">
            {stageCards.map((sc) => (
              <span
                key={sc.key}
                className={`gc-stage-track ${sc.done ? 'is-done' : ''}`}
              />
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {stageCards.map((sc) => (
              <button
                key={sc.key}
                type="button"
                onClick={() => onOpenStage(sc.key)}
                className="flex items-start justify-between gap-3 rounded-xl border border-line bg-elev/30 p-4 text-left transition-colors hover:border-fg/30 hover:bg-elev/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg border border-line bg-panel text-foreground">
                    {sc.done ? (
                      <CheckCircle2 size={16} className="text-emerald-500" aria-hidden />
                    ) : (
                      <sc.icon size={16} aria-hidden />
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground">
                      {sc.step}. {sc.title}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{sc.summary}</p>
                    <div className="mt-2">
                      <Badge tone={sc.badge.tone}>{sc.badge.text}</Badge>
                    </div>
                  </div>
                </div>
                <ChevronRight size={16} className="mt-1 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            ))}
          </div>
        </Card>
      )}
    </div>
  )
}
