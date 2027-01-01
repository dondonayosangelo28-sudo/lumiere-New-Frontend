import { useNotify } from '../../components/ui/Notifications'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Pencil, UserRound, Shield, Settings as Gear, SquarePen, Lock, Check, Sun, Moon } from 'lucide-react'
import { Button, Card, Field, IconButton, Input, PageHeader, Segmented, Toggle, cx } from '../../components/ui/ui'
import { type Route } from '../../navigation'
import { PasswordInput, PasswordRequirements, Notice } from '../../components/auth/AuthShell'
import { authService, updateOwnProfile } from '../../auth/mockAuthService'
import { passwordError } from '../../auth/passwordPolicy'
import { authMessage } from '../../auth/messages'
import { isAuthError } from '../../auth/types'
import { accountName, type Account } from '../../auth/store'
import { normalizeAccountId } from '../../auth/identity'
import { canAccess } from '../../auth/roleConfig'
import { AccessDenied } from '../dashboard/RoleViews'
import { getStorageErrorMessage, STORAGE_MESSAGES, verifiedStorageSetItem } from '../../operations/storage-errors'

type Tab = 'settings-profile' | 'settings-security' | 'settings-app'

function Profile({ account, mobileCrew = false }: { account: Account; mobileCrew?: boolean }) {
  const [editing, setEditing] = useState(false)
  const [p, setP] = useState({ first: account.firstName, last: account.lastName })
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const notify = useNotify()
  const reset = () => setP({ first: account.firstName, last: account.lastName })
  const save = async () => {
    setBusy(true)
    try {
      await updateOwnProfile({ firstName: p.first, lastName: p.last })
      setErrors({})
      setEditing(false)
      notify({ tone: 'success', text: 'Profile updated.' })
    } catch (e) {
      setErrors(isAuthError(e) ? (e.fieldErrors ?? {}) : {})
      notify({ tone: 'error', text: authMessage(e) })
    } finally {
      setBusy(false)
    }
  }
  const cancel = () => {
    reset()
    setErrors({})
    setEditing(false)
  }
  const detailText = mobileCrew ? '[overflow-wrap:anywhere]' : 'truncate'
  return (
    <>
      <div className={cx('flex justify-between', mobileCrew ? 'items-start gap-3' : 'flex-wrap items-start gap-4')}>
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="grid size-[52px] shrink-0 place-items-center rounded-full bg-[#3c3d41] text-muted-foreground"><UserRound size={22} strokeWidth={1.6} /></span>
          <div className="min-w-0">
            <p className={cx(detailText, 'text-[18px] font-semibold')}>{accountName(account)}</p>
            <p className={cx(detailText, 'text-[13px] text-muted-foreground')}>{account.email}</p>
          </div>
        </div>
        {mobileCrew && !editing && (
          <IconButton
            icon={Pencil}
            label="Edit profile"
            disabled={busy}
            onClick={() => setEditing(true)}
            className="shrink-0 lg:hidden"
          />
        )}
        {!mobileCrew && <div className="flex items-center gap-2">
          {editing && <button type="button" disabled={busy} onClick={cancel} className="flex h-8 items-center rounded-full border border-edge px-3 text-[12px] font-semibold hover:bg-fg/[0.08]">Cancel</button>}
          <button type="button" disabled={busy} onClick={() => (editing ? void save() : setEditing(true))} className="flex h-8 items-center gap-2 rounded-full border border-edge px-3 text-[12px] font-semibold transition-colors hover:bg-fg/[0.08] disabled:opacity-60">{editing ? <Check size={14} /> : <SquarePen size={14} />} {editing ? (busy ? 'Saving…' : 'Save Changes') : 'Edit Profile'}</button>
        </div>}
      </div>
      <div className="mt-7 grid gap-x-5 gap-y-5 md:grid-cols-2">
        <Field label="First Name"><Input disabled={!editing || busy} value={p.first} aria-invalid={!!errors.firstName} onChange={(e) => setP({ ...p, first: e.target.value })} />{errors.firstName && <span className="mt-1 block text-xs text-danger">{errors.firstName}</span>}</Field>
        <Field label="Last Name"><Input disabled={!editing || busy} value={p.last} aria-invalid={!!errors.lastName} onChange={(e) => setP({ ...p, last: e.target.value })} />{errors.lastName && <span className="mt-1 block text-xs text-danger">{errors.lastName}</span>}</Field>
        <Field label="Email Address"><Input disabled readOnly value={account.email} /></Field>
        <Field label="Role"><Input disabled readOnly value={account.role} /><span className="mt-1 block text-xs text-muted-foreground">Your role is assigned by a System Admin and cannot be changed here.</span></Field>
      </div>
      {mobileCrew && editing && (
        <div className="mt-5 flex flex-col gap-2 min-[400px]:flex-row min-[400px]:justify-end">
          <Button type="button" variant="outline" disabled={busy} onClick={cancel}>Cancel</Button>
          <Button type="button" icon={Check} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save Changes'}</Button>
        </div>
      )}
    </>
  )
}

function Security({ fullWidthMobileSubmit = false }: { fullWidthMobileSubmit?: boolean } = {}) {
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [conf, setConf] = useState('')
  const [errors, setErrors] = useState<{ cur?: string; next?: string; conf?: string; form?: string }>({})
  const notify = useNotify()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (pending.current) return
    const v = { cur: cur ? undefined : 'Enter your current password.', next: passwordError(next) || undefined, conf: !conf ? 'Confirm your new password.' : conf !== next ? 'Passwords do not match.' : undefined }
    setErrors(v)
    if (v.cur || v.next || v.conf) return
    pending.current = true
    setBusy(true)
    try {
      await authService.changePassword({ currentPassword: cur, password: next })
      setCur(''), setNext(''), setConf('')
      setErrors({})
      notify({ tone: 'success', text: 'Password updated. You stay signed in here; your other sessions were signed out.' })
    } catch (err) {
      const f = isAuthError(err) ? err.fieldErrors : undefined
      setErrors({ cur: f?.currentPassword, next: f?.password, form: f?.currentPassword || f?.password ? undefined : authMessage(err) })
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <form noValidate onSubmit={submit}>
      <div className="flex items-center gap-3">
        <span className="grid size-12 place-items-center rounded-full bg-elev"><Lock size={18} /></span>
        <div>
          <p className="text-base font-semibold">Change Password</p>
          <p className="text-xs text-muted-foreground">Update your password to keep your account secure</p>
        </div>
      </div>
      <div className="mt-6 grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-x-8 lg:gap-y-5">
        <div className="flex flex-col gap-4 lg:col-start-1 lg:row-start-1 lg:gap-5">
          <PasswordInput label="Current Password" autoComplete="current-password" value={cur} onChange={setCur} error={errors.cur} disabled={busy} />
          <PasswordInput label="New Password" value={next} onChange={setNext} error={errors.next} describedBy="change-requirements" disabled={busy} />
          <PasswordInput label="Confirm New Password" value={conf} onChange={setConf} error={errors.conf} disabled={busy} />
          {errors.form && <Notice tone="error">{errors.form}</Notice>}
        </div>
        <div className="lg:col-start-2 lg:row-start-1 lg:row-span-2">
          <PasswordRequirements id="change-requirements" password={next} confirm={conf} />
        </div>
        <div className="flex items-center justify-end lg:col-start-1 lg:row-start-2">
          <Button type="submit" disabled={busy} aria-busy={busy} className={fullWidthMobileSubmit ? 'w-full lg:w-auto' : undefined}>{busy ? 'Updating password…' : 'Change Password'}</Button>
        </div>
      </div>
    </form>
  )
}

export type AppPreferencesState = {
  email: boolean
  push: boolean
  weekly: boolean
  compact: boolean
  analytics: boolean
}

const DEFAULT_APP_PREFERENCES: AppPreferencesState = {
  email: true,
  push: false,
  weekly: true,
  compact: false,
  analytics: true,
}

const PREF_EVENT = 'lumiere:app-preferences'

function prefsStorageKey(accountId: number) {
  return 'lumiere.app.preferences.v2:' + accountId
}

type PrefsReadStatus = 'valid' | 'missing' | 'corrupted' | 'inaccessible'

function readAppPreferencesWithStatus(accountId: number | null): {
  status: PrefsReadStatus
  prefs: AppPreferencesState
} {
  if (typeof window === 'undefined' || accountId === null) {
    return { status: 'inaccessible', prefs: DEFAULT_APP_PREFERENCES }
  }
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(prefsStorageKey(accountId))
  } catch {
    return { status: 'inaccessible', prefs: DEFAULT_APP_PREFERENCES }
  }
  if (raw === null) {
    return { status: 'missing', prefs: DEFAULT_APP_PREFERENCES }
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AppPreferencesState>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: 'corrupted', prefs: DEFAULT_APP_PREFERENCES }
    }
    return { status: 'valid', prefs: { ...DEFAULT_APP_PREFERENCES, ...parsed } }
  } catch {
    return { status: 'corrupted', prefs: DEFAULT_APP_PREFERENCES }
  }
}

export function readAppPreferences(emailOrAccountId?: string | number | null, email?: string): AppPreferencesState {
  if (typeof window === 'undefined') return DEFAULT_APP_PREFERENCES
  const accountId = normalizeAccountId(emailOrAccountId)
  return readAppPreferencesWithStatus(accountId).prefs
}

export function writeAppPreferences(
  next: AppPreferencesState,
  emailOrAccountId?: string | number | null,
  email?: string,
): { ok: true } | { ok: false; error: string } {
  if (typeof window === 'undefined') return { ok: true }
  const accountId = normalizeAccountId(emailOrAccountId)
  if (accountId === null) {
    return { ok: false, error: STORAGE_MESSAGES.unavailable }
  }
  const current = readAppPreferencesWithStatus(accountId)
  if (current.status === 'corrupted') {
    return { ok: false, error: STORAGE_MESSAGES.saveFailed }
  }
  if (current.status === 'inaccessible') {
    return { ok: false, error: STORAGE_MESSAGES.unavailable }
  }
  try {
    verifiedStorageSetItem(window.localStorage, prefsStorageKey(accountId), JSON.stringify(next))
    window.dispatchEvent(
      new CustomEvent(PREF_EVENT, {
        detail: { accountId, email: email?.trim().toLowerCase() },
      }),
    )
    return { ok: true }
  } catch (err) {
    return { ok: false, error: getStorageErrorMessage(err) }
  }
}

export function updateAppPreferences(
  patch: Partial<AppPreferencesState>,
  emailOrAccountId?: string | number | null,
  email?: string,
): { ok: true; prefs: AppPreferencesState } | { ok: false; error: string } {
  if (typeof window === 'undefined') {
    return { ok: true, prefs: { ...DEFAULT_APP_PREFERENCES, ...patch } }
  }
  const accountId = normalizeAccountId(emailOrAccountId)
  if (accountId === null) {
    return { ok: false, error: STORAGE_MESSAGES.unavailable }
  }
  const current = readAppPreferencesWithStatus(accountId)
  if (current.status === 'corrupted') {
    return { ok: false, error: STORAGE_MESSAGES.saveFailed }
  }
  if (current.status === 'inaccessible') {
    return { ok: false, error: STORAGE_MESSAGES.unavailable }
  }
  const merged = { ...current.prefs, ...patch }
  const res = writeAppPreferences(merged, accountId, email)
  if (!res.ok) return res
  return { ok: true, prefs: merged }
}

export function AppPreferencesList({
  accountId,
  email,
  compact = false,
  dark,
  setDark,
}: {
  accountId?: number | string | null
  email?: string
  compact?: boolean
  dark?: boolean
  setDark?: (v: boolean) => void
}) {
  const notify = useNotify()
  const [s, setS] = useState<AppPreferencesState>(() => readAppPreferences(accountId, email))
  useEffect(() => {
    setS(readAppPreferences(accountId, email))
    const onSync = () => setS(readAppPreferences(accountId, email))
    window.addEventListener(PREF_EVENT, onSync)
    return () => window.removeEventListener(PREF_EVENT, onSync)
  }, [accountId, email])

  const rows: [keyof AppPreferencesState, string, string][] = [
    ['email', 'Email notifications', 'Receive account and activity updates by email'],
    ['push', 'Push notifications', 'Get real-time alerts in the browser'],
    ['weekly', 'Weekly digest', 'A summary of platform metrics every Monday'],
    ['compact', 'Compact tables', 'Reduce row height in data tables'],
    ['analytics', 'Usage analytics', 'Share anonymous usage to improve the product'],
  ]

  return (
    <ul className={cx('divide-y divide-line', !compact && 'mt-6')}>
      {dark !== undefined && setDark && (
        <li className="flex items-center justify-between gap-4 py-3.5 first:pt-0">
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-foreground">Appearance</p>
            <p className="text-xs text-muted-foreground">Active theme: {dark ? 'Dark' : 'Light'}</p>
          </div>
          <Segmented
            compact
            keyboardNavigation
            options={[
              { value: 'light', label: 'Light', icon: Sun },
              { value: 'dark', label: 'Dark', icon: Moon },
            ]}
            value={dark ? 'dark' : 'light'}
            onChange={(v) => setDark(v === 'dark')}
          />
        </li>
      )}
      {rows.map(([k, title, desc]) => (
        <li key={k} className="flex items-center justify-between gap-4 py-3.5 last:pb-0">
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-foreground">{title}</p>
            <p className="text-xs text-muted-foreground">{desc}</p>
          </div>
          <Toggle
            label={title}
            checked={s[k]}
            onChange={(v) => {
              const res = updateAppPreferences({ [k]: v }, accountId, email)
              if (!res.ok) {
                notify({ tone: 'error', text: res.error })
                return
              }
              setS(res.prefs)
            }}
          />
        </li>
      ))}
    </ul>
  )
}

function AppSettings({
  accountId,
  email,
  dark,
  setDark,
  showHeader = true,
}: {
  accountId?: number | string | null
  email?: string
  dark?: boolean
  setDark?: (v: boolean) => void
  showHeader?: boolean
}) {
  return (
    <>
      {showHeader && (
        <div className="flex items-center gap-3">
          <span className="grid size-12 place-items-center rounded-full bg-elev"><Gear size={18} /></span>
          <div>
            <p className="text-base font-semibold">App Settings</p>
            <p className="text-xs text-muted-foreground">Notifications and display preferences</p>
          </div>
        </div>
      )}
      <AppPreferencesList accountId={accountId} email={email} compact={!showHeader} dark={dark} setDark={setDark} />
    </>
  )
}

export default function SettingsPage({
  account,
  tab,
  go,
  onHome,
  dark,
  setDark,
  prototypeTools,
}: {
  account: Account
  tab: Tab
  prototypeTools?: ReactNode
  go: (r: Route) => void
  onHome: () => void
  dark: boolean
  setDark: (v: boolean) => void
}) {
  const tabs = [
    { id: 'settings-profile', label: 'Profile', icon: UserRound },
    { id: 'settings-security', label: 'Security', icon: Shield },
    { id: 'settings-app', label: 'App Settings', icon: Gear },
  ] as const
  const visibleTabs = tabs.filter((t) => canAccess(account.role, t.id))
  if (!canAccess(account.role, tab)) return <AccessDenied go={go} />
  const current = visibleTabs.find((t) => t.id === tab)!
  const isGroundCrew = account.role === 'Ground Crew'
  const [mobileView, setMobileView] = useState<'menu' | Tab>(() => {
    if (!isGroundCrew) return tab
    if (typeof window !== 'undefined') {
      const saved = window.history.state?.gcSettings
      if (saved === 'settings-profile' || saved === 'settings-security' || saved === 'settings-app') {
        return saved
      }
    }
    return 'menu'
  })
  const enteredViaMenuRef = useRef(
    isGroundCrew && typeof window !== 'undefined' && Boolean(window.history.state?.gcSettings),
  )

  useEffect(() => {
    if (!isGroundCrew || typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('crew:settings-view', { detail: { view: mobileView } }))
  }, [isGroundCrew, mobileView])

  useEffect(() => {
    if (!isGroundCrew || typeof window === 'undefined') return
    const onPopState = (event: PopStateEvent) => {
      const next = event.state?.gcSettings as 'menu' | Tab | undefined
      if (next === 'menu') {
        setMobileView('menu')
      } else if (next === 'settings-profile' || next === 'settings-security' || next === 'settings-app') {
        setMobileView(next)
        go(next)
      } else if (enteredViaMenuRef.current) {
        go('module-profile')
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [go, isGroundCrew])

  const openMobileChoice = (next: Tab) => {
    if (typeof window !== 'undefined') {
      if (!enteredViaMenuRef.current) {
        enteredViaMenuRef.current = true
      }
      window.history.pushState({ ...(window.history.state ?? {}), gcSettings: next }, '')
    }
    setMobileView(next)
    go(next)
  }

  const handleMobileBackFromDetail = () => {
    if (typeof window !== 'undefined' && window.history.state?.gcSettings === mobileView) {
      window.history.back()
    } else {
      setMobileView('menu')
    }
  }

  const isMenu = isGroundCrew && mobileView === 'menu'
  const detailTab = isGroundCrew && mobileView !== 'menu' ? mobileView : tab
  const detailCurrent = visibleTabs.find((t) => t.id === detailTab) ?? current
  const detailSubtitle: Record<Tab, string> = {
    'settings-profile': 'Your contact details and account role',
    'settings-security': 'Update your password and account security',
    'settings-app': 'Notifications and display preferences',
  }

  return (
    <>
      {isGroundCrew && (
        <div
          className="lg:hidden"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          {isMenu ? (
            <>
              <header className="mb-5 grid h-11 grid-cols-[44px_1fr_44px] items-center">
                <button
                  type="button"
                  aria-label="Back to Profile"
                  onClick={() => go('module-profile')}
                  className="-ml-2 grid size-11 place-items-center rounded-full text-foreground transition-colors hover:bg-elev focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                >
                  <ArrowLeft size={20} aria-hidden="true" />
                </button>
                <h1 className="text-center text-[17px] font-semibold tracking-tight text-foreground">
                  Settings
                </h1>
                <span className="size-11" aria-hidden="true" />
              </header>
              <Card className="overflow-hidden rounded-2xl p-0">
                <div className="px-4 pb-1.5 pt-4">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
                    Account
                  </p>
                </div>
                <div className="divide-y divide-edge/70">
                  {visibleTabs
                    .filter((t) => t.id === 'settings-profile' || t.id === 'settings-security')
                    .map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => openMobileChoice(t.id)}
                        className="flex min-h-[52px] w-full items-center gap-3.5 px-4 py-3 text-left text-[15px] font-medium text-foreground transition-colors hover:bg-[#f5f5f5]/80 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring dark:hover:bg-fg/[0.06]"
                      >
                        <t.icon size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="flex-1">{t.label}</span>
                        <ChevronRight size={17} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      </button>
                    ))}
                </div>
                {visibleTabs.some((t) => t.id === 'settings-app') && (
                  <>
                    <div className="border-t border-edge px-4 pb-1.5 pt-4">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
                        Preferences
                      </p>
                    </div>
                    <div className="divide-y divide-edge/70">
                      {visibleTabs
                        .filter((t) => t.id === 'settings-app')
                        .map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => openMobileChoice(t.id)}
                            className="flex min-h-[52px] w-full items-center gap-3.5 px-4 py-3 text-left text-[15px] font-medium text-foreground transition-colors hover:bg-[#f5f5f5]/80 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring dark:hover:bg-fg/[0.06]"
                          >
                            <t.icon size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span className="flex-1">{t.label}</span>
                            <ChevronRight size={17} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                          </button>
                        ))}
                      {prototypeTools}
                    </div>
                  </>
                )}
              </Card>
            </>
          ) : (
            <>
              <div className="mb-6">
                <button
                  type="button"
                  aria-label="Back to Settings"
                  onClick={handleMobileBackFromDetail}
                  className="-ml-2 mb-2 grid size-10 place-items-center rounded-full text-foreground transition-colors hover:bg-elev focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                >
                  <ArrowLeft size={21} aria-hidden="true" />
                </button>
                <h1 className="text-[28px] font-bold leading-tight tracking-tight text-foreground">
                  {detailCurrent.label}
                </h1>
                <p className="mt-1.5 text-[14px] text-muted-foreground">
                  {detailSubtitle[detailTab]}
                </p>
              </div>
              <Card className="p-5 sm:p-6">
                {detailTab === 'settings-profile' && <Profile key={account.id} account={account} mobileCrew />}
                {detailTab === 'settings-security' && <Security fullWidthMobileSubmit />}
                {detailTab === 'settings-app' && <AppSettings accountId={account.id} email={account.email} dark={dark} setDark={setDark} showHeader={false} />}
              </Card>
            </>
          )}
        </div>
      )}
      <div className={cx(isGroundCrew && 'hidden lg:block')}>
        <PageHeader
          large
          hideCrumbsOnMobile={isGroundCrew}
          onHome={onHome}
          crumbs={['Dashboard', 'Settings', current.label]}
          title="Settings"
          subtitle="Manage your account settings and preferences"
        />
        <div className="grid items-start gap-4 lg:grid-cols-[260px_1fr]">
          <Card className="p-3">
            {visibleTabs.map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  setMobileView(t.id)
                  go(t.id)
                }}
                className={cx(
                  'relative mb-1.5 flex w-full items-center gap-2 overflow-hidden rounded-md px-4 py-3 text-[14px] font-semibold transition-colors duration-150',
                  tab === t.id ? 'bg-[#f5f5f5] text-foreground dark:bg-fg/20' : 'text-foreground hover:bg-[#f5f5f5]/80 dark:hover:bg-fg/[0.06]',
                )}
              >
                {tab === t.id && <span className="absolute inset-y-0 left-0 w-[3px] bg-fg" />}
                <t.icon size={16} /> {t.label}
              </button>
            ))}
            {prototypeTools}
          </Card>
          <Card className="p-5 sm:p-6">
            {tab === 'settings-profile' && <Profile key={account.id} account={account} />}
            {tab === 'settings-security' && <Security />}
            {tab === 'settings-app' && <AppSettings accountId={account.id} email={account.email} />}
          </Card>
        </div>
      </div>
    </>
  )
}
