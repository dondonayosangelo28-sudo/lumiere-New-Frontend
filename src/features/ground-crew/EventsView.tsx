import { useState } from 'react'
import { CalendarDays, ChevronRight, Hammer, MapPin, Search, ShieldCheck } from 'lucide-react'
import { Badge, Card, Input } from '../../components/ui/ui'
import { useOperationsStore, type OpsActor } from '../../operations/store'
import {
  formatDateRangeKeys,
  getGroundCrewWorkspaceData,
  type EventScopeInfo,
} from './ground-crew-model'

type EventFilter = 'All' | 'Current' | 'Completed'

export default function EventsView({
  actor,
  onOpenEvent,
}: {
  actor: OpsActor
  onOpenEvent: (eventId: string) => void
}) {
  const state = useOperationsStore()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<EventFilter>('All')

  const { eventScopes } = getGroundCrewWorkspaceData(state, actor.email)
  const q = search.trim().toLowerCase()

  const isCompletedEvent = (es: EventScopeInfo) =>
    Boolean(es.order.warehouseClosed || es.stageStatus.returnChecklistDone)

  const filtered = eventScopes.filter((es) => {
    if (filter === 'Current' && isCompletedEvent(es)) return false
    if (filter === 'Completed' && !isCompletedEvent(es)) return false
    if (!q) return true
    return (
      es.order.eventTitle.toLowerCase().includes(q) ||
      es.order.venue.toLowerCase().includes(q) ||
      es.assignedJobs.some((j) => j.job.spec.name.toLowerCase().includes(q))
    )
  })

  return (
    <div className="gc-page">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Events</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Events and production jobs assigned to your Ground Crew account.
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[220px] flex-1 max-w-md">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            aria-label="Search events"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search event, venue, or production build…"
            className="pl-9"
          />
        </div>

        <div className="flex items-center gap-1.5" role="group" aria-label="Filter events">
          {(['All', 'Current', 'Completed'] as EventFilter[]).map((key) => {
            const active = filter === key
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(key)}
                className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'border-fg bg-invert text-invert-fg'
                    : 'border-line bg-panel text-muted-foreground hover:text-foreground'
                }`}
              >
                {key}
              </button>
            )
          })}
        </div>
      </div>

      {filtered.length === 0 ? (
        <Card className="p-8 text-center space-y-2">
          <p className="text-base font-semibold text-foreground">
            {eventScopes.length === 0 ? 'No assigned events or scheduled work yet' : 'No matching events'}
          </p>
          <p className="text-sm text-muted-foreground">
            {eventScopes.length === 0
              ? 'Events will appear here when Warehouse adds you to an event crew roster or assigns a production job.'
              : 'Try adjusting your search or filter selection.'}
          </p>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {filtered.map((es) => {
            const completed = isCompletedEvent(es)
            const doneStages = [
              es.stageStatus.loadingDone,
              es.stageStatus.arrivalDone,
              es.stageStatus.pulloutDone,
              es.stageStatus.returnChecklistDone,
            ].filter(Boolean).length

            return (
              <button
                key={es.order.eventId}
                type="button"
                onClick={() => onOpenEvent(es.order.eventId)}
                className="group rounded-xl border border-line bg-card p-5 text-left transition-colors hover:border-fg/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-foreground group-hover:underline">
                        {es.order.eventTitle}
                      </h2>
                      <Badge tone={completed ? 'success' : 'warning'}>
                        {es.order.warehouseClosed ? 'Closed' : completed ? 'Return Audited' : 'Active'}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      <MapPin size={12} className="mr-1 inline -mt-0.5" aria-hidden />
                      {es.order.venue}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <CalendarDays size={12} className="mr-1 inline -mt-0.5" aria-hidden />
                      {formatDateRangeKeys(es.eventStartDate, es.eventEndDate)}
                    </p>
                  </div>
                  <ChevronRight size={16} className="mt-1 shrink-0 text-muted-foreground" aria-hidden />
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-1.5">
                  {es.hasProduction && (
                    <Badge tone={es.isProductionLeadOnAnyJob ? 'info' : 'neutral'}>
                      <Hammer size={11} className="mr-1 inline" aria-hidden />
                      {es.isProductionLeadOnAnyJob
                        ? `Production Lead (${es.assignedJobs.length})`
                        : `Production (${es.assignedJobs.length})`}
                    </Badge>
                  )}
                  {es.hasOnsite && (
                    <Badge tone={es.isOnsiteLead ? 'info' : 'neutral'}>
                      <ShieldCheck size={11} className="mr-1 inline" aria-hidden />
                      {es.isOnsiteLead ? 'Onsite Event Lead' : `Onsite · ${doneStages}/4`}
                    </Badge>
                  )}
                </div>

                {es.hasOnsite && (
                  <div className="gc-stage-progress mt-3" aria-hidden="true">
                    {[
                      es.stageStatus.loadingDone,
                      es.stageStatus.arrivalDone,
                      es.stageStatus.pulloutDone,
                      es.stageStatus.returnChecklistDone,
                    ].map((done, idx) => (
                      <span key={idx} className={`gc-stage-track ${done ? 'is-done' : ''}`} />
                    ))}
                  </div>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
