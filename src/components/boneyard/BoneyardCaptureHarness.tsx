import { useMemo } from 'react'
import { KeyRound, Mail } from 'lucide-react'
import Shell from '../layout/Shell'
import BoneRegion from '../ui/BoneRegion'
import { accountTarget, getState, recordAudit, update, type Account, type Role } from '../../auth/store'
import Overview from '../../pages/dashboard/Overview'
import AccountsPage from '../../pages/admin/Accounts'
import SecurityPage from '../../pages/admin/Security'
import AuditLogsPage from '../../pages/admin/AuditLogs'
import SettingsPage from '../../pages/settings/Settings'
import EventManager, { StudioDashboard } from '../../features/event-manager/EventManager'
import { ModulePlaceholder, RoleDashboard } from '../../pages/dashboard/RoleViews'
import { roleModules } from '../../auth/roleConfig'
import WarehouseDashboard from '../../features/warehouse/WarehouseDashboard'
import WarehouseModulePage from '../../features/warehouse/WarehouseModules'
import { StockLinesTable, type ReplenishmentLine } from '../../features/warehouse/modules/ReplenishmentDeficitsModule'
import GroundCrewModulePage, { GroundCrewDashboardSummary } from '../../features/ground-crew/GroundCrewModules'
import AuthShell, { AuthButton, AuthField, AuthHeading, AuthIcon, PasswordInput, PasswordRequirements } from '../auth/AuthShell'
import { projects as seedProjects, deletedProjects as seedDeletedProjects } from '../../data'
import type { Route } from '../../navigation'

const noop = () => {}

const SAMPLE_REPLENISHMENT_LINES: ReplenishmentLine[] = [
  {
    id: 'cap-rep-1',
    kind: 'event',
    eventId: 'evt-cap-1',
    eventTitle: 'Midnight Blue Gala',
    assetId: 'evtast-0016',
    assetCode: 'AST-0016',
    assetName: 'Clear glass vase',
    needed: 24,
    inStock: 12,
    missing: 12,
    onTheWay: 0,
    stillToOrder: 12,
    totalOrderedQty: 0,
    totalReceivedQty: 0,
    status: 'To order',
    linkedOrders: [],
    openOrders: [],
    orderByDateKey: '2026-12-20',
    alertLevel: 'Due soon',
  },
  {
    id: 'cap-rep-2',
    kind: 'event',
    eventId: 'evt-cap-1',
    eventTitle: 'Midnight Blue Gala',
    assetId: 'evtast-0019',
    assetCode: 'AST-0019',
    assetName: 'LED pillar candle set',
    needed: 36,
    inStock: 18,
    missing: 18,
    onTheWay: 18,
    stillToOrder: 0,
    totalOrderedQty: 18,
    totalReceivedQty: 0,
    status: 'Ordered',
    linkedOrders: [],
    openOrders: [],
  },
]

function seedCaptureStateOnce() {
  const st = getState()
  if (st.locks.length > 0 && st.sessions.length > 0 && st.audit.length >= 4) return
  update((d) => {
    const now = Date.now()
    const admin = d.accounts.find((a) => a.role === 'System Admin') ?? d.accounts[0]
    const crew = d.accounts.find((a) => a.email === 'crew7@demo.com') ?? d.accounts[d.accounts.length - 1]
    if (d.sessions.length === 0 && admin) {
      d.sessions.push({
        id: 'cap_ses_1',
        accountId: admin.id,
        role: admin.role,
        device: 'Chrome on Windows',
        startedAt: now - 12 * 60_000,
        lastActivityAt: now,
        persistence: 'local',
        status: 'active',
        endedAt: null,
        endReason: null,
      })
    }
    if (d.locks.length === 0 && crew) {
      d.locks.push({
        accountId: crew.id,
        consecutiveFailures: 5,
        lockedUntil: now + 10 * 60_000,
        lockedAt: now - 5 * 60_000,
      })
    }
    if (d.audit.length < 4 && admin) {
      for (let i = 0; i < 4; i += 1) {
        recordAudit(d, {
          actor: { account: admin, role: admin.role },
          action: i % 2 === 0 ? 'Account edited' : 'Login succeeded',
          target: accountTarget(admin),
          result: 'Success',
          description: 'Representative capture audit entry.',
        })
      }
    }
  })
}

function accountForRole(role: Role): Account {
  const accounts = getState().accounts
  return accounts.find((a) => a.role === role && !a.deletedAt) ?? accounts[0]
}

export default function BoneyardCaptureHarness({
  path,
  dark,
  setDark,
}: {
  path: string
  dark: boolean
  setDark: (v: boolean) => void
}) {
  useMemo(() => seedCaptureStateOnce(), [])

  const admin = accountForRole('System Admin')
  const executive = accountForRole('Executive')
  const eventManager = accountForRole('Event Manager')
  const warehouse = accountForRole('Warehouse Operations Manager')
  const crew = accountForRole('Ground Crew')
  const dummyProjects = { all: seedProjects, setAll: noop, trash: seedDeletedProjects, setTrash: noop, onHome: noop }

  if (path === '/__boneyard/auth-set-password') {
    return (
      <AuthShell dark={dark} setDark={setDark} icon={<AuthIcon icon={KeyRound} />}>
        <BoneRegion name="auth-set-password" loading={false}>
          <AuthHeading title="Set up your password" subtitle="Create a password to activate your account." />
          <form noValidate onSubmit={(e) => e.preventDefault()} className="flex flex-col gap-4">
            <p className="-mt-2 text-center text-[14px] text-foreground">
              Welcome, <span className="font-semibold">Demo Ground Crew</span>
            </p>
            <AuthField label="Email Address" icon={Mail} type="email" value="crew@demo.com" readOnly hint="Role: Ground Crew, assigned by your System Admin" />
            <PasswordInput label="New Password" value="Lumiere#2026" onChange={noop} />
            <PasswordInput label="Confirm Password" value="Lumiere#2026" onChange={noop} />
            <PasswordRequirements id="capture-reqs" password="Lumiere#2026" confirm="Lumiere#2026" />
            <AuthButton type="submit">Set Password & Activate Account</AuthButton>
            <AuthButton variant="link" onClick={noop}>Back to Login</AuthButton>
          </form>
        </BoneRegion>
      </AuthShell>
    )
  }

  let shellAccount: Account = admin
  let shellRoute: Route = 'overview'
  let content: React.ReactNode = null

  switch (path) {
    case '/__boneyard/admin-overview':
      content = <BoneRegion name="route-admin-overview" loading={false}><Overview onOpen={noop} /></BoneRegion>
      break
    case '/__boneyard/admin-accounts':
      shellRoute = 'accounts'
      content = <BoneRegion name="route-accounts" loading={false}><AccountsPage actor={admin} onHome={noop} /></BoneRegion>
      break
    case '/__boneyard/admin-security-activity':
      shellRoute = 'security'
      content = <BoneRegion name="route-security" loading={false}><SecurityPage account={admin} go={noop} onLogout={noop} initialTab="activity" /></BoneRegion>
      break
    case '/__boneyard/admin-security-locked':
      shellRoute = 'security'
      content = <SecurityPage account={admin} go={noop} onLogout={noop} initialTab="locked" />
      break
    case '/__boneyard/admin-security-sessions':
      shellRoute = 'security'
      content = <SecurityPage account={admin} go={noop} onLogout={noop} initialTab="sessions" />
      break
    case '/__boneyard/admin-audit-logs':
      shellRoute = 'audit-logs'
      content = <BoneRegion name="route-audit-logs" loading={false}><AuditLogsPage account={admin} go={noop} /></BoneRegion>
      break
    case '/__boneyard/settings':
      shellRoute = 'settings-profile'
      content = <BoneRegion name="route-settings" loading={false}><SettingsPage account={admin} tab="settings-profile" go={noop} onHome={noop} dark={dark} setDark={setDark} /></BoneRegion>
      break
    case '/__boneyard/event-manager-dashboard':
      shellAccount = eventManager
      content = (
        <BoneRegion name="route-event-manager-dashboard" loading={false}>
          <StudioDashboard user={{ name: eventManager.displayName ?? eventManager.email, email: eventManager.email }} go={noop} />
        </BoneRegion>
      )
      break
    case '/__boneyard/event-manager-pitches':
      shellAccount = eventManager
      shellRoute = 'module-client-pitching'
      content = (
        <BoneRegion name="route-event-manager" loading={false}>
          <EventManager route="module-client-pitching" user={{ name: eventManager.displayName ?? eventManager.email, email: eventManager.email }} />
        </BoneRegion>
      )
      break
    case '/__boneyard/event-manager-concepts':
      shellAccount = eventManager
      shellRoute = 'module-event-concepts'
      content = <EventManager route="module-event-concepts" user={{ name: eventManager.displayName ?? eventManager.email, email: eventManager.email }} />
      break
    case '/__boneyard/event-manager-calendar':
      shellAccount = eventManager
      shellRoute = 'module-event-creation'
      content = <EventManager route="module-event-creation" user={{ name: eventManager.displayName ?? eventManager.email, email: eventManager.email }} />
      break
    case '/__boneyard/event-manager-assets':
      shellAccount = eventManager
      shellRoute = 'module-asset-requests'
      content = <EventManager route="module-asset-requests" user={{ name: eventManager.displayName ?? eventManager.email, email: eventManager.email }} />
      break
    case '/__boneyard/executive':
      shellAccount = executive
      content = (
        <>
          <BoneRegion name="route-executive-dashboard" loading={false}>
            <RoleDashboard account={executive} go={noop} projectData={dummyProjects} onLogout={noop} />
          </BoneRegion>
          <div className="mt-6">
            <BoneRegion name="route-role-module" loading={false}>
              <ModulePlaceholder module={roleModules.Executive[0]} go={noop} />
            </BoneRegion>
          </div>
        </>
      )
      break
    case '/__boneyard/warehouse-dashboard':
      shellAccount = warehouse
      content = (
        <BoneRegion name="route-warehouse-dashboard" loading={false}>
          <WarehouseDashboard onNavigate={noop} />
        </BoneRegion>
      )
      break
    case '/__boneyard/warehouse-replenishment':
      shellAccount = warehouse
      shellRoute = 'module-replenishment-deficits'
      content = (
        <>
          <BoneRegion name="route-warehouse-module" loading={false}>
            <WarehouseModulePage
              moduleKey="replenishment-deficits"
              rawRoute="module-replenishment-deficits"
              actor={{ accountId: String(warehouse.id), name: warehouse.displayName ?? warehouse.email, email: warehouse.email, role: warehouse.role }}
              onNavigate={noop}
            />
          </BoneRegion>
          <StockLinesTable lines={SAMPLE_REPLENISHMENT_LINES} onLog={noop} />
        </>
      )
      break
    case '/__boneyard/warehouse-vendors':
      shellAccount = warehouse
      shellRoute = 'module-vendors'
      content = (
        <WarehouseModulePage
          moduleKey="vendors"
          rawRoute="module-vendors"
          actor={{ accountId: String(warehouse.id), name: warehouse.displayName ?? warehouse.email, email: warehouse.email, role: warehouse.role }}
          onNavigate={noop}
        />
      )
      break
    case '/__boneyard/ground-crew-home':
      shellAccount = crew
      content = (
        <BoneRegion name="route-ground-crew-home" loading={false}>
          <GroundCrewDashboardSummary
            account={crew}
            actor={{ accountId: String(crew.id), name: crew.displayName ?? crew.email, email: crew.email, role: crew.role }}
            onNavigate={noop}
            onLogout={noop}
          />
        </BoneRegion>
      )
      break
    case '/__boneyard/ground-crew-events':
      shellAccount = crew
      shellRoute = 'module-events'
      content = (
        <BoneRegion name="route-ground-crew-module" loading={false}>
          <GroundCrewModulePage
            moduleKey="events"
            rawRoute="module-events"
            account={crew}
            actor={{ accountId: String(crew.id), name: crew.displayName ?? crew.email, email: crew.email, role: crew.role }}
            onNavigate={noop}
            onLogout={noop}
          />
        </BoneRegion>
      )
      break
    default:
      content = <BoneRegion name="route-admin-overview" loading={false}><Overview onOpen={noop} /></BoneRegion>
  }

  return (
    <Shell account={shellAccount} route={shellRoute} go={noop} dark={dark} setDark={setDark} onLogout={noop}>
      {/* The snapshot walker ignores overflow clipping. Limit scrollable fixtures
          to visible rows and capture the calendar's viewport instead of all 24 hours. */}
      <style>{`
        [data-boneyard="dashboard-quick-tasks"] ul > li:nth-child(n+4),
        [data-boneyard="route-warehouse-dashboard"] ul.overflow-y-auto > li:nth-child(n+5) {
          visibility: hidden;
        }
        [data-boneyard="em-calendar-view"] .overflow-y-auto > div {
          height: 100% !important;
        }
        [data-boneyard="em-calendar-view"] .overflow-y-auto [aria-hidden="true"] > * {
          display: none;
        }
        [data-boneyard="em-calendar-view"] .overflow-y-auto [aria-hidden="true"] {
          visibility: hidden;
        }
      `}</style>
      {content}
    </Shell>
  )
}
