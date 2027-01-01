import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { currentAccount } from '../../auth/session'
import { getState, storeRevision, subscribe as subscribeAuth } from '../../auth/store'
import { accountsVersion, subscribeAccounts } from '../../auth/mockAuthService'
import { presenceRevision, subscribePresence } from '../../auth/presence'
import { engagementRevision, subscribeEngagement } from '../../auth/engagement'
import { useNow } from '../../components/admin/AdminKit'
import { insightsMetrics } from '../../dashboard/dashboardMetrics'
import { useNotify } from '../../components/ui/Notifications'
import { getStorageErrorMessage, STORAGE_MESSAGES, verifiedStorageSetItem } from '../../operations/storage-errors'
import {
  ChevronLeft,
  ChevronRight,
  Users,
  TrendingUp,
  Clock,
  Circle,
  CircleCheck,
  Plus,
  Target,
  Activity,
  Moon,
  Pencil,
  X,
  Cloud,
  Sun,
} from 'lucide-react'
import { Card, PageHeader, Segmented, cx } from '../../components/ui/ui'
import BoneRegion from '../../components/ui/BoneRegion'
import { initialTasks } from '../../data'
import { DateRangePicker, ExportMenu, defaultThisMonthRange, type DashboardDateRange } from './OverviewExtras'
import { AdminSummaryCards, AuditActivity, SignInActivity, UsersByRole } from './AdminDashboardCards'
import type { AdminNavigation } from '../../components/admin/adminNavigation'


import { Hero } from '../../components/dashboard/WelcomeHero'

export { Hero }

export const adminGreeting = (h: number) =>
  h < 5 ? 'Time to reflect' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : h < 22 ? 'Nice to see you' : 'Wrapping up the day'

const BLUE = '#2563eb'
const GREEN = '#10b981'
const GRAY = '#9ca3af'

type InsightMetric = {
  label: string
  sub: string
  value: number
  available?: boolean
  color: string
  icon: typeof Target
}

function formatInsightMetric(metric: Pick<InsightMetric, 'value' | 'available'>): { text: string; ringPct: number } {
  if (metric.available === false || !Number.isFinite(metric.value) || metric.value === 0) {
    return { text: '0%', ringPct: 0 }
  }
  if (metric.value < 0) {
    const magnitude = Math.abs(metric.value)
    return { text: `Down ${magnitude}%`, ringPct: Math.min(100, magnitude) }
  }
  return { text: `${metric.value}%`, ringPct: Math.min(100, metric.value) }
}

function Insights() {
  useSyncExternalStore(subscribeAccounts, accountsVersion)
  useSyncExternalStore(subscribePresence, presenceRevision)
  useSyncExternalStore(subscribeEngagement, engagementRevision)
  const now = useNow(5_000)
  const [tab, setTab] = useState<'account' | 'trends'>('account')
  const metrics = insightsMetrics(getState(), now)

  const trendsSet: InsightMetric[] = [
    {
      label: 'User Growth',
      sub: 'Month-over-month change',
      value: metrics.trends.userGrowth,
      available: metrics.trends.userGrowthHasBaseline,
      color: GREEN,
      icon: TrendingUp,
    },
    { label: 'Engagement Rate', sub: 'Daily active users', value: metrics.trends.engagementRate, color: BLUE, icon: Users },
    {
      label: 'Retention',
      sub: 'User retention rate',
      value: metrics.trends.retention,
      available: metrics.trends.retentionHasBaseline,
      color: GRAY,
      icon: Target,
    },
  ]
  const accountSet: InsightMetric[] = [
    { label: 'Active Users', sub: 'Active accounts share', value: metrics.account.activeUsersPct, color: GREEN, icon: Users },
    { label: 'Pending Users', sub: 'Pending activation share', value: metrics.account.pendingUsersPct, color: BLUE, icon: Clock },
    { label: 'Inactive Users', sub: 'Inactive accounts share', value: metrics.account.inactiveUsersPct, color: GRAY, icon: Activity },
  ]
  const set = tab === 'account' ? accountSet : trendsSet
  const { text: centerText } = formatInsightMetric(set[0])
  return (
    <Card className="p-5">
      <h3 className="text-[16px] font-semibold text-foreground">Insights</h3>
      <p className="mb-4 text-[14px] text-muted-foreground">Trends and account status</p>
      <Segmented
        keyboardNavigation
        value={tab}
        onChange={setTab}
        options={[
          { value: 'account', label: 'Accounts', icon: Users },
          { value: 'trends', label: 'Trends', icon: TrendingUp },
        ]}
      />
      <div className="dashboard-inset mt-4 rounded-2xl border border-line/80 bg-card p-5 dark:border-transparent dark:bg-fg/[0.03]">
        <div className="flex flex-wrap items-center justify-center gap-6">
          <div className="relative size-40 shrink-0">
            <svg viewBox="0 0 120 120" className="size-full -rotate-90 scale-[1.13]" aria-hidden="true">
              {set.map((r, i) => {
                const rad = 52 - i * 11
                const c = 2 * Math.PI * rad
                const { ringPct } = formatInsightMetric(r)
                const length = c * (ringPct / 100)
                const offset = c - length
                return (
                  <g key={r.label}>
                    {/* Track ring */}
                    <circle
                      cx="60"
                      cy="60"
                      r={rad}
                      fill="none"
                      stroke="currentColor"
                      className="text-fg/[0.08]"
                      strokeWidth="6.5"
                    />
                    {/* Value progress arc */}
                    <circle
                      cx="60"
                      cy="60"
                      r={rad}
                      fill="none"
                      stroke={r.color}
                      strokeWidth="6.5"
                      strokeLinecap="round"
                      strokeDasharray={c}
                      strokeDashoffset={offset}
                      className="transition-all duration-500 ease-out"
                    />
                  </g>
                )
              })}
            </svg>
            <div className="absolute inset-0 flex items-center justify-center">
              <span
                className={cx('whitespace-nowrap font-bold leading-none tracking-tight text-foreground', centerText.length >= 5 ? 'text-[20px]' : 'text-[26px]')}
              >
                {centerText}
              </span>
            </div>
          </div>
          <ul key={tab} className="min-w-44 flex-1 space-y-4 animate-fade-up">
            {set.map((r) => (
              <li key={r.label} className="relative flex items-center gap-3">
                <span
                  className="grid size-9 shrink-0 place-items-center rounded-full"
                  style={{
                    backgroundColor: `${r.color}22`,
                    color: r.color,
                  }}
                >
                  <r.icon size={16} strokeWidth={2} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-semibold leading-tight text-muted-foreground">
                    {r.label}
                  </span>
                  <span className="block text-[12px] leading-tight text-muted-foreground">
                    {r.sub}
                  </span>
                </span>
                <span
                  className="min-w-[4.75rem] shrink-0 self-center whitespace-nowrap text-right text-[14px] font-bold tabular-nums text-foreground"
                  style={{ color: r.color }}
                >
                  {formatInsightMetric(r).text}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Card>
  )
}

type QuickTask = { id: number; title: string; done: boolean }

const QUICK_TASKS_STORAGE_PREFIX = 'lumiere.admin.quickTasks.v1:'

function quickTasksStorageKey(accountId: number) {
  return `${QUICK_TASKS_STORAGE_PREFIX}${accountId}`
}

function defaultQuickTasks(): QuickTask[] {
  return initialTasks.map((t) => ({ ...t }))
}

function isValidQuickTask(value: unknown): value is QuickTask {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.id === 'number' &&
    Number.isFinite(candidate.id) &&
    typeof candidate.title === 'string' &&
    typeof candidate.done === 'boolean'
  )
}

type QuickTasksReadStatus = 'valid' | 'missing' | 'corrupted' | 'inaccessible'

function readQuickTasksWithStatus(accountId: number | null): {
  status: QuickTasksReadStatus
  tasks: QuickTask[]
} {
  if (!accountId || typeof localStorage === 'undefined') {
    return { status: 'inaccessible', tasks: defaultQuickTasks() }
  }
  let raw: string | null = null
  try {
    raw = localStorage.getItem(quickTasksStorageKey(accountId))
  } catch {
    return { status: 'inaccessible', tasks: defaultQuickTasks() }
  }
  if (raw === null) {
    return { status: 'missing', tasks: defaultQuickTasks() }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return { status: 'corrupted', tasks: defaultQuickTasks() }
    }
    if (parsed.length === 0) {
      return { status: 'valid', tasks: [] }
    }
    const valid = parsed.filter(isValidQuickTask).map((t) => ({
      ...t,
      id: t.id,
      title: t.title,
      done: t.done,
    }))
    if (valid.length !== parsed.length) {
      return { status: 'corrupted', tasks: defaultQuickTasks() }
    }
    return { status: 'valid', tasks: valid }
  } catch {
    return { status: 'corrupted', tasks: defaultQuickTasks() }
  }
}

function loadQuickTasks(accountId: number | null): QuickTask[] {
  return readQuickTasksWithStatus(accountId).tasks
}

function saveQuickTasks(
  accountId: number | null,
  tasks: QuickTask[],
): { ok: true } | { ok: false; error: string } {
  if (!accountId || typeof localStorage === 'undefined') {
    return { ok: false, error: STORAGE_MESSAGES.unavailable }
  }
  const current = readQuickTasksWithStatus(accountId)
  if (current.status === 'corrupted') {
    return { ok: false, error: STORAGE_MESSAGES.saveFailed }
  }
  if (current.status === 'inaccessible') {
    return { ok: false, error: STORAGE_MESSAGES.unavailable }
  }
  try {
    verifiedStorageSetItem(localStorage, quickTasksStorageKey(accountId), JSON.stringify(tasks))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: getStorageErrorMessage(err) }
  }
}

function QuickTasks() {
  useSyncExternalStore(subscribeAuth, storeRevision)
  const accountId = currentAccount()?.id ?? null
  const [tasks, setTasks] = useState<QuickTask[]>(() => loadQuickTasks(accountId))
  const [tab, setTab] = useState<'active' | 'done'>('active')
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null)

  useEffect(() => {
    setTasks(loadQuickTasks(accountId))
    setEditing(null)
  }, [accountId])

  const notifyToast = useNotify()

  const updateTasks = (updater: (prev: QuickTask[]) => QuickTask[]): boolean => {
    const current = readQuickTasksWithStatus(accountId)
    if (current.status === 'inaccessible') {
      notifyToast({ tone: 'error', text: STORAGE_MESSAGES.unavailable })
      return false
    }
    if (current.status === 'corrupted') {
      notifyToast({ tone: 'error', text: STORAGE_MESSAGES.saveFailed })
      return false
    }
    const next = updater(current.tasks)
    const res = saveQuickTasks(accountId, next)
    if (!res.ok) {
      notifyToast({ tone: 'error', text: res.error })
      return false
    }
    setTasks(next)
    return true
  }

  const loading = false
  const active = tasks.filter((t) => !t.done)
  const done = tasks.filter((t) => t.done)
  const list = tab === 'active' ? active : done
  const notify = (text: string) => notifyToast({ tone: 'success', text })
  const add = () => {
    if (!draft.trim()) return
    if (!updateTasks((ts) => [{ id: Date.now(), title: draft.trim(), done: false }, ...ts])) {
      return
    }
    setDraft('')
    setTab('active')
    notify('Task added')
  }
  const saveEdit = () => {
    if (editing && editing.text.trim()) {
      if (!updateTasks((ts) => ts.map((x) => (x.id === editing.id ? { ...x, title: editing.text.trim() } : x)))) {
        return
      }
    }
    setEditing(null)
  }
  return (
    <Card className="flex flex-col p-4">
      <h3 className="text-[16px] font-semibold text-foreground">Quick Tasks</h3>
      <p className="mb-6 text-[14px] text-muted-foreground">Manage your daily tasks</p>
      <Segmented
        value={tab}
        onChange={setTab}
        options={[
          { value: 'active', label: `Active (${active.length})`, icon: Circle },
          { value: 'done', label: `Completed (${done.length})`, icon: CircleCheck },
        ]}
      />
      <div className="dashboard-inset mt-4 flex-1 rounded-xl border border-line/80 bg-card p-4 dark:border-transparent dark:bg-fg/[0.04]">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            add()
          }}
          className="flex gap-2"
        >
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Add a quick task..."
            className="h-10 flex-1 rounded-md border border-line bg-field px-3 text-[14px] outline-none ring-1 ring-transparent transition-shadow placeholder:text-muted-foreground focus:ring-fg/20 dark:border-transparent dark:bg-fg/[0.08]"
          />
          <button aria-label="Add task" className="grid size-10 place-items-center rounded-md bg-[#2c2c2c] text-[#f5f7f8] transition-colors hover:bg-[#1f1f1f] dark:bg-fg/50 dark:text-[#151515] dark:hover:bg-fg/70">
            <Plus size={16} />
          </button>
        </form>
        <BoneRegion name="dashboard-quick-tasks" loading={loading} hasData={list.length > 0} statusLabel="Loading quick tasks…" className="mt-5">
          <ul className="max-h-[232px] space-y-2 overflow-y-auto pr-1">
            {list.map((t) => (
              <li key={t.id} className={cx('group flex items-center gap-3 rounded-md border border-line bg-card px-3 py-3 transition-colors duration-150 animate-fade-up dark:border-fg/[0.04] dark:bg-transparent', t.done ? 'bg-[#f5f5f5] hover:bg-[#eeeeee] dark:bg-fg/[0.08] dark:hover:bg-fg/[0.12]' : 'hover:bg-[#f7f9fb] dark:hover:bg-fg/[0.05]')}>
                <input
                  type="checkbox"
                  checked={t.done}
                  aria-label={`${t.done ? 'Mark active' : 'Mark complete'}: ${t.title}`}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked
                    if (updateTasks((ts) => ts.map((x) => (x.id === t.id && x.done !== checked ? { ...x, done: checked } : x)))) {
                      notify(checked ? 'Task completed' : 'Task moved to Active')
                    }
                  }}
                  className="size-4 shrink-0 cursor-pointer accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                />
                {editing?.id === t.id ? (
                  <input
                    autoFocus
                    value={editing.text}
                    onChange={(e) => setEditing({ id: t.id, text: e.target.value })}
                    onBlur={saveEdit}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') saveEdit()
                      if (e.key === 'Escape') setEditing(null)
                    }}
                    className="h-7 flex-1 rounded-md border border-muted bg-elev px-2 text-[13px] outline-none"
                  />
                ) : (
                  <span className={cx('flex-1 text-[14px] font-medium transition-colors', t.done && 'text-muted-foreground line-through')}>{t.title}</span>
                )}
                <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                  <button aria-label="Edit task" onClick={() => setEditing({ id: t.id, text: t.title })} className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-elev hover:text-foreground">
                    <Pencil size={13} />
                  </button>
                  <button
                    aria-label="Delete task"
                    onClick={() => {
                      if (updateTasks((ts) => ts.filter((x) => x.id !== t.id))) {
                        notify('Task deleted')
                      }
                    }}
                    className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-elev hover:text-danger"
                  >
                    <X size={14} />
                  </button>
                </div>
              </li>
            ))}
            {!loading && list.length === 0 && <li className="py-8 text-center text-xs text-muted-foreground">Nothing here yet</li>}
          </ul>
        </BoneRegion>
      </div>
    </Card>
  )
}

function Calendar() {
  const today = useMemo(() => new Date(), [])
  const [view, setView] = useState(new Date(today.getFullYear(), today.getMonth(), 1))
  const [sel, setSel] = useState(today)
  const cells = useMemo(() => {
    const start = new Date(view)
    start.setDate(1 - view.getDay())
    const days = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate()
    const weeks = Math.ceil((view.getDay() + days) / 7)
    return Array.from({ length: weeks * 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i))
  }, [view])
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString()
  return (
    <Card className="p-4">
      <h3 className="text-[16px] font-semibold text-foreground">Calendar</h3>
      <p className="text-[14px] text-muted-foreground">{sel.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
      <div className="mx-auto mt-14 w-full max-w-[320px] pb-2">
        <div className="flex items-center justify-between">
          <button aria-label="Previous month" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() - 1, 1))} className="grid size-7 place-items-center rounded-full transition-colors hover:bg-fg/10">
            <ChevronLeft size={16} />
          </button>
          <span key={view.toISOString()} className="text-[14px] font-semibold animate-fade-up">{view.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</span>
          <button aria-label="Next month" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() + 1, 1))} className="grid size-7 place-items-center rounded-full transition-colors hover:bg-fg/10">
            <ChevronRight size={16} />
          </button>
        </div>
        <div className="mt-4 grid grid-cols-7 gap-y-[5px] text-center">
          {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => (
            <span key={d} className="pb-2 text-[12px] text-muted-foreground">{d}</span>
          ))}
          {cells.map((d) => {
            const inMonth = d.getMonth() === view.getMonth()
            const isSel = same(d, sel)
            return (
              <button
                key={d.toISOString()}
                onClick={() => setSel(d)}
                className={cx(
                  'mx-auto grid size-9 place-items-center rounded-[3px] text-[16px] tabular-nums transition-colors duration-150',
                  isSel ? 'bg-[#2c2c2c] text-[#f5f7f8] dark:bg-[#e5e5e5] dark:text-[#151515]' : 'hover:bg-fg/10',
                  !inMonth && !isSel && 'text-muted-foreground',
                  same(d, today) && !isSel && 'ring-1 ring-fg/30',
                )}
              >
                {d.getDate()}
              </button>
            )
          })}
        </div>
      </div>
    </Card>
  )
}

export default function Overview({ onOpen }: { onOpen: (nav: AdminNavigation) => void }) {
  const [dateRange, setDateRange] = useState<DashboardDateRange>(() => defaultThisMonthRange())
  const [calendarApplySeq, setCalendarApplySeq] = useState(0)
  return (
    <>
      <PageHeader
        crumbs={['Dashboard']}
        title="Dashboard"
        subtitle="Monitor key metrics and manage your platform"
        actions={
          <>
            <DateRangePicker
              value={dateRange}
              onApply={(next) => {
                setDateRange(next)
                setCalendarApplySeq((n) => n + 1)
              }}
            />
            <ExportMenu />
          </>
        }
      />
      <div id="dashboard-image-export" className="dashboard-surfaces grid gap-4 xl:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-4 xl:col-span-2">
          <Hero getGreeting={adminGreeting} />
          <AdminSummaryCards onOpen={onOpen} />
          <div className="grid gap-4 lg:grid-cols-2">
            <QuickTasks />
            <Calendar />
          </div>
          <AuditActivity dateRange={dateRange} calendarApplySeq={calendarApplySeq} />
        </div>
        <div className="min-w-0 space-y-4">
          <Insights />
          <SignInActivity dateRange={dateRange} calendarApplySeq={calendarApplySeq} />
          <UsersByRole />
        </div>
      </div>
    </>
  )
}
