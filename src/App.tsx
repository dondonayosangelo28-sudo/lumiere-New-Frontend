import { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import Shell from './components/layout/Shell'
import { qualityInspectionAvailable } from './operations/quality-inspection'
import BoneRegion from './components/ui/BoneRegion'
import { useAppNavigation, type Route } from './navigation'
import { useTheme } from './theme'
import { accountName, type Role } from './auth/store'
import { isEventManagerRoute } from './features/event-manager/routes'
import { canAccess } from './auth/roleConfig'
import Login from './pages/auth/Login'
import ForgotPassword from './pages/auth/ForgotPassword'
import SetPassword from './pages/auth/SetPassword'
import IosThemeDiagnostic from './components/prototype/IosThemeDiagnostic'
import { prototypeToolsEnabled } from './auth/prototypeAuth'
import { signOut, signOutForDemoReset, takeSignOutNotice, useSession } from './auth/session'
import { projects as seedProjects, deletedProjects as seedDeletedProjects } from './data'

const Overview = lazy(() => import('./pages/dashboard/Overview'))
const AccountsPage = lazy(() => import('./pages/admin/Accounts'))
const SecurityPage = lazy(() => import('./pages/admin/Security'))
const AuditLogsPage = lazy(() => import('./pages/admin/AuditLogs'))
const ProjectsPage = lazy(() => import('./pages/projects/Projects'))
const SettingsPage = lazy(() => import('./pages/settings/Settings'))
const EventManager = lazy(() => import('./features/event-manager/EventManager'))
const AccessDenied = lazy(() => import('./pages/dashboard/RoleViews').then((m) => ({ default: m.AccessDenied })))
const RoleDashboard = lazy(() => import('./pages/dashboard/RoleViews').then((m) => ({ default: m.RoleDashboard })))
const RoleModulePage = lazy(() => import('./pages/dashboard/RoleViews').then((m) => ({ default: m.RoleModulePage })))

const isBoneyardCaptureMode = () => typeof window !== 'undefined' && (window as unknown as { __BONEYARD_BUILD?: boolean }).__BONEYARD_BUILD === true
const BoneyardCaptureHarness = isBoneyardCaptureMode()
  ? lazy(() => import('./components/boneyard/BoneyardCaptureHarness'))
  : null

function routeBoneName(role: Role, route: Route): string {
  if (route === 'overview') {
    if (role === 'System Admin') return 'route-admin-overview'
    if (role === 'Executive') return 'route-executive-dashboard'
    if (role === 'Event Manager') return 'route-event-manager-dashboard'
    if (role === 'Warehouse Operations Manager') return 'route-warehouse-dashboard'
    if (role === 'Ground Crew') return 'route-ground-crew-home'
    return 'route-role-module'
  }
  if (route === 'accounts' || route === 'accounts-deleted') return 'route-accounts'
  if (route === 'security') return 'route-security'
  if (route === 'audit-logs') return 'route-audit-logs'
  if (route.startsWith('settings')) return 'route-settings'
  if (isEventManagerRoute(route)) return 'route-event-manager'
  if (role === 'Warehouse Operations Manager') return 'route-warehouse-module'
  if (role === 'Ground Crew') return 'route-ground-crew-module'
  return 'route-role-module'
}

const PrototypeTools = prototypeToolsEnabled || qualityInspectionAvailable
  ? lazy(() => import('./components/prototype/PrototypeTools'))
  : null

export default function App() {
  const [dark, setDark] = useTheme()
  const [notice, setNotice] = useState(takeSignOutNotice)
  const {
    route,
    path,
    inviteToken,
    intent,
    accountsIntent,
    securityIntent,
    navigate,
    toLogin,
    go,
    open,
    home,
    resetRoute,
  } = useAppNavigation()

  useEffect(() => {
    if (route !== 'overview') {
      window.dispatchEvent(new CustomEvent('app:navigate', { detail: { route } }))
    }
  }, [route])

  const [openAccountId, setOpenAccountId] = useState<number | null>(null)
  const [projects, setProjects] = useState(seedProjects)
  const [deletedProjects, setDeletedProjects] = useState(seedDeletedProjects)

  // The signed-in account comes from the session; it is null whenever no valid session is held.
  const onForcedSignOut = useCallback((message: string) => {
    takeSignOutNotice()
    setNotice(message)
    resetRoute()
  }, [resetRoute])
  const account = useSession(onForcedSignOut)

  const logout = async () => {
    await signOut()
    resetRoute()
    window.scrollTo({ top: 0 })
  }
  const projectProps = { all: projects, setAll: setProjects, trash: deletedProjects, setTrash: setDeletedProjects, onHome: home }

  const crewSettingsTools = account?.role === 'Ground Crew' && path !== '/set-password' && path !== '/forgot-password'
  const tools = PrototypeTools && (
    <Suspense fallback={null}>
      <PrototypeTools
        // Opening an invite simulates the invited person, so the admin preview signs out.
        openInvitation={async (token) => { await signOut(); navigate('/set-password', token) }}
        openRecovery={async () => { await signOut(); navigate('/forgot-password') }}
        onReset={() => (setNotice(signOutForDemoReset()), setProjects(seedProjects), setDeletedProjects(seedDeletedProjects), resetRoute())}
        inSettings={crewSettingsTools}
      />
    </Suspense>
  )

  if (BoneyardCaptureHarness && path.startsWith('/__boneyard')) {
    return (
      <Suspense fallback={null}>
        <BoneyardCaptureHarness path={path} dark={dark} setDark={setDark} />
      </Suspense>
    )
  }

  if (path === '/set-password') return <>{<SetPassword key={inviteToken ?? 'none'} token={inviteToken} dark={dark} setDark={setDark} onLogin={toLogin} />}{tools}<IosThemeDiagnostic dark={dark} setDark={setDark} /></>
  if (path === '/forgot-password') return <><ForgotPassword dark={dark} setDark={setDark} onLogin={toLogin} />{tools}<IosThemeDiagnostic dark={dark} setDark={setDark} /></>
  if (!account) return <><Login key={notice} notice={notice} dark={dark} setDark={setDark} onForgot={() => navigate('/forgot-password')} onLogin={() => (setNotice(''), resetRoute())} />{tools}<IosThemeDiagnostic dark={dark} setDark={setDark} /></>

  const isAdmin = account.role === 'System Admin'
  const page = (
    <>
      {route === 'overview' && (isAdmin ? <Overview onOpen={open} /> : <RoleDashboard account={account} go={go} projectData={projectProps} onLogout={logout} />)}
      {route === 'security' && <SecurityPage key={securityIntent ? intent!.id : 'security'} account={account} go={go} onLogout={logout} initialTab={securityIntent?.tab} initialFailedLast24h={securityIntent?.failedLast24h} />}
      {route === 'audit-logs' && <AuditLogsPage account={account} go={go} />}
      {route.startsWith('module-') && !isEventManagerRoute(route) && <RoleModulePage account={account} route={route} go={go} onLogout={logout} />}
      {isEventManagerRoute(route) && <EventManager key={`${account.id}:${route}`} route={route} user={{ accountId: account.id, name: accountName(account), email: account.email }} />}
      {route === 'accounts' && <AccountsPage key={accountsIntent ? intent!.id : 'accounts'} actor={account} onHome={home} openAccountId={openAccountId} onOpened={() => setOpenAccountId(null)} initialRole={accountsIntent?.role} initialStatus={accountsIntent?.status} />}
      {route === 'accounts-deleted' && <AccountsPage key="deleted" deleted actor={account} onHome={home} />}
      {route === 'projects' && <ProjectsPage {...projectProps} />}
      {route === 'projects-deleted' && <ProjectsPage deleted {...projectProps} />}
      {route.startsWith('settings') && <SettingsPage account={account} tab={route as 'settings-profile'} go={go} onHome={home} dark={dark} setDark={setDark} prototypeTools={crewSettingsTools && tools} />}
    </>
  )

  return (
    <>
      <Shell account={account} route={route} go={go} dark={dark} setDark={setDark} onLogout={logout}>
        <Suspense
          fallback={
            <BoneRegion name={routeBoneName(account.role, route)} loading statusLabel="Loading view…" />
          }
        >
          {!canAccess(account.role, route) ? <AccessDenied go={go} /> : page}
        </Suspense>
      </Shell>
      {!crewSettingsTools && tools}
      <IosThemeDiagnostic dark={dark} setDark={setDark} />
    </>
  )
}
