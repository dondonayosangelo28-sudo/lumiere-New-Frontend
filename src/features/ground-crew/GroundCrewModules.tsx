import './ground-crew.css'
import type { Account } from '../../auth/store'
import {
  setOperationsNavigationContext,
  useOperationsNavigationContext,
  useOperationsStore,
  type OperationsNavigationContext,
  type OpsActor,
} from '../../operations/store'
import {
  getGroundCrewWorkspaceData,
  type OnsiteStageKey,
} from './ground-crew-model'
import HomeView from './HomeView'
import EventsView from './EventsView'
import EventDetailView from './EventDetailView'
import ProductionAssetView from './ProductionAssetView'
import OnsiteStageView from './OnsiteStageView'
import AttendanceView from './AttendanceView'
import CalendarView from './CalendarView'
import ProfileView from './ProfileView'

export function GroundCrewDashboardSummary({
  account,
  actor,
  onNavigate,
}: {
  account: Account
  actor: OpsActor
  onNavigate: (
    route: string,
    ctx?: string | Partial<OperationsNavigationContext>,
  ) => void
  onLogout?: () => void
}) {
  return <HomeView account={account} actor={actor} onNavigate={onNavigate} />
}

export default function GroundCrewModulePage({
  moduleKey,
  account,
  actor,
  onNavigate,
  onLogout,
}: {
  moduleKey: string
  rawRoute?: string
  account: Account
  actor: OpsActor
  onNavigate: (
    route: string,
    ctx?: string | Partial<OperationsNavigationContext>,
  ) => void
  onLogout?: () => void
}) {
  const state = useOperationsStore()
  const navCtx = useOperationsNavigationContext()
  const { eventScopes } = getGroundCrewWorkspaceData(state, actor.email)

  if (moduleKey === 'calendar') {
    return <CalendarView actor={actor} onNavigate={onNavigate} />
  }

  if (moduleKey === 'profile') {
    return (
      <ProfileView
        account={account}
        actor={actor}
        onNavigate={onNavigate}
        onLogout={onLogout}
      />
    )
  }

  // Events & deep operational sub-views strictly scoped to actor's assigned events & jobs
  const activeEventScope = navCtx.eventId
    ? eventScopes.find((es) => es.order.eventId === navCtx.eventId)
    : undefined

  const activeJobScope =
    activeEventScope && navCtx.jobId
      ? activeEventScope.assignedJobs.find((js) => js.job.id === navCtx.jobId)
      : undefined

  const op = navCtx.groundCrewOperation

  if (activeEventScope && op === 'attendance') {
    const workGroup =
      navCtx.workGroup === 'Production' || (activeJobScope && navCtx.workGroup !== 'Onsite')
        ? 'Production'
        : 'Onsite'
    return (
      <AttendanceView
        actor={actor}
        eventScope={activeEventScope}
        workGroup={workGroup}
        jobId={activeJobScope?.job.id}
        initialDate={navCtx.attendanceDate}
        onBack={() =>
          setOperationsNavigationContext(
            {
              eventId: activeEventScope.order.eventId,
              jobId: activeJobScope?.job.id,
              groundCrewOperation: activeJobScope ? 'evidence' : 'event',
            },
            { merge: false },
          )
        }
      />
    )
  }

  if (activeEventScope && activeJobScope && op === 'evidence') {
    return (
      <ProductionAssetView
        actor={actor}
        eventScope={activeEventScope}
        jobScope={activeJobScope}
        onBack={() =>
          setOperationsNavigationContext(
            {
              eventId: activeEventScope.order.eventId,
              groundCrewOperation: 'event',
            },
            { merge: false },
          )
        }
        onOpenAttendance={(jobId) =>
          setOperationsNavigationContext(
            {
              eventId: activeEventScope.order.eventId,
              jobId,
              workGroup: 'Production',
              groundCrewOperation: 'attendance',
            },
            { merge: true },
          )
        }
      />
    )
  }

  const mappedStage: OnsiteStageKey | null =
    op === 'loading'
      ? 'loading'
      : op === 'venue-arrival'
        ? 'arrival'
        : op === 'pullout'
          ? 'pullout'
          : op === 'return-audit'
            ? 'return-audit'
            : null

  if (activeEventScope && mappedStage) {
    return (
      <OnsiteStageView
        actor={actor}
        eventScope={activeEventScope}
        stage={mappedStage}
        onSelectStage={(nextStage) =>
          setOperationsNavigationContext(
            {
              eventId: activeEventScope.order.eventId,
              groundCrewOperation: nextStage === 'arrival' ? 'venue-arrival' : nextStage,
            },
            { merge: true },
          )
        }
        onBack={() =>
          setOperationsNavigationContext(
            {
              eventId: activeEventScope.order.eventId,
              groundCrewOperation: 'event',
            },
            { merge: false },
          )
        }
      />
    )
  }

  if (activeEventScope && (op === 'event' || op === 'overview' || !op)) {
    return (
      <EventDetailView
        actor={actor}
        eventScope={activeEventScope}
        onBack={() =>
          setOperationsNavigationContext(
            { eventId: undefined, jobId: undefined, groundCrewOperation: 'overview' },
            { merge: false },
          )
        }
        onOpenAsset={(jobId) =>
          setOperationsNavigationContext(
            {
              eventId: activeEventScope.order.eventId,
              jobId,
              groundCrewOperation: 'evidence',
            },
            { merge: true },
          )
        }
        onOpenStage={(stage) =>
          setOperationsNavigationContext(
            {
              eventId: activeEventScope.order.eventId,
              groundCrewOperation: stage === 'arrival' ? 'venue-arrival' : stage,
            },
            { merge: true },
          )
        }
        onOpenAttendance={(workGroup, jobId) =>
          setOperationsNavigationContext(
            {
              eventId: activeEventScope.order.eventId,
              jobId,
              workGroup,
              groundCrewOperation: 'attendance',
            },
            { merge: true },
          )
        }
      />
    )
  }

  return (
    <EventsView
      actor={actor}
      onOpenEvent={(eventId) =>
        setOperationsNavigationContext(
          { eventId, jobId: undefined, groundCrewOperation: 'event' },
          { merge: false },
        )
      }
    />
  )
}
