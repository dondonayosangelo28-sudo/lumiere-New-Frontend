import { useCloseOnOverlay } from '../overlay/OverlayLayer'
import Tooltip from '../ui/Tooltip'
import { PageScrollIndicator } from '../ui/ScrollIndicator'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  Menu,
  Search,
  Sun,
  Moon,
  Bell,
  ChevronDown,
  ChevronRight,
  Home,
  Users,
  Settings,
  LogOut,
  Trash2,
  Check,
  X,
  UserRound,
  type LucideIcon,
} from 'lucide-react'
import { cx } from '../ui/ui'
import CommandPalette from './CommandPalette'
import GroundCrewMobileNav, { useIsIosMobileDevice } from './GroundCrewMobileNav'
import { NavigationContext } from './NavigationContext'
import { adminModules, roleModules } from '../../auth/roleConfig'
import { accountName, type Account, type Role } from '../../auth/store'
import { resolveOperationsRoute, setOperationsNavigationContext, useOperationsNavigationContext } from '../../operations/navigation-context'
import { useOperationsStore } from '../../operations/store-core'
import {
  getGroundCrewWorkspaceData,
  getNotificationReadSet,
  saveNotificationReadSet,
} from '../../features/ground-crew/ground-crew-model'
import { fmtStamp } from '../../features/event-manager/shared'
import type { Route } from '../../navigation'

export type { Route }

function useOverlayPresence(open: boolean, exitMs = 200) {
  const [rendered, setRendered] = useState(open)
  const [visible, setVisible] = useState(open)

  useEffect(() => {
    if (open) {
      setRendered(true)
      let raf2 = 0
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setVisible(true))
      })
      return () => {
        cancelAnimationFrame(raf1)
        cancelAnimationFrame(raf2)
      }
    }
    setVisible(false)
    const timer = setTimeout(() => setRendered(false), exitMs)
    return () => clearTimeout(timer)
  }, [open, exitMs])

  return { rendered, visible }
}

type NavItem = { label: string; icon: LucideIcon; route?: Route; children?: { label: string; icon: LucideIcon; route: Route }[] }

type NavGroup = { section: string; items: NavItem[] }

// Sidebar contents come from the signed-in account's role.
function navFor(role: Role): NavGroup[] {
  const account: NavGroup = { section: 'Account', items: [{ label: 'Settings', icon: Settings, route: 'settings-profile' }] }
  if (role === 'Event Manager') {
    const byKey = new Map(roleModules['Event Manager'].map((m) => [m.key, m]))
    const toNavItem = (key: string): NavItem => {
      const m = byKey.get(key)!
      return { label: m.label, icon: m.icon, route: `module-${m.key}` as Route }
    }
    return [
      {
        section: 'Event Manager',
        items: [
          { label: 'Overview', icon: Home, route: 'overview' },
          ...['client-pitching', 'event-concepts', 'event-creation', 'asset-requests'].map(toNavItem),
        ],
      },
      account,
    ]
  }
  if (role === 'Warehouse Operations Manager') {
    const byKey = new Map(roleModules['Warehouse Operations Manager'].map((m) => [m.key, m]))
    const toNavItem = (key: string): NavItem => {
      const m = byKey.get(key)!
      return { label: m.label, icon: m.icon, route: `module-${m.key}` as Route }
    }
    return [
      {
        section: 'Warehouse Operations Manager',
        items: [
          { label: 'Dashboard', icon: Home, route: 'overview' },
          toNavItem('events'),
          toNavItem('dispatch-returns'),
        ],
      },
      {
        section: 'Inventory',
        items: ['asset-inventory', 'replenishment-deficits', 'vendors'].map(toNavItem),
      },
      {
        section: 'Execution',
        items: ['crew-scheduling', 'production', 'verification', 'damage-missing-reports'].map(toNavItem),
      },
      account,
    ]
  }
  if (role === 'Ground Crew') {
    const byKey = new Map(roleModules['Ground Crew'].map((m) => [m.key, m]))
    const toNavItem = (key: string): NavItem => {
      const m = byKey.get(key)!
      return { label: m.label, icon: m.icon, route: `module-${m.key}` as Route }
    }
    return [
      {
        section: 'Ground Crew',
        items: [
          { label: 'Home', icon: Home, route: 'overview' },
          toNavItem('events'),
          toNavItem('calendar'),
        ],
      },
      account,
    ]
  }
  if (role !== 'System Admin') {
    return [
      { section: role, items: [{ label: 'Dashboard', icon: Home, route: 'overview' }, ...roleModules[role].map((m) => ({ label: m.label, icon: m.icon, route: `module-${m.key}` as Route }))] },
      account,
    ]
  }
  return [
    {
      section: 'Administration',
      items: [
        { label: 'Dashboard', icon: Home, route: 'overview' },
        { label: 'Users', icon: Users, children: [{ label: 'All', icon: Users, route: 'accounts' }, { label: 'Deleted', icon: Trash2, route: 'accounts-deleted' }] },
        ...adminModules.map((m) => ({ label: m.label, icon: m.icon, route: m.key as Route })),
      ],
    },
    account,
  ]
}

export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'

export function Logo() {
  return (
    <span className="flex items-center">
      <img src="/lumiere-logo.png" alt="Lumière" className="h-6 w-auto object-contain dark:invert" />
    </span>
  )
}

function Sidebar({ role, route, go, open, onClose, collapsed, onExpand, onLogout, drawerAnim = 'fade', drawerPos = 'fixed' }: { role: Role; route: Route; go: (r: Route) => void; open: boolean; onClose: () => void; collapsed: boolean; onExpand: () => void; onLogout: () => void; drawerAnim?: 'fade' | 'transform'; drawerPos?: 'fixed' | 'absolute' }) {
  // Rail mode applies on desktop only; the mobile drawer always shows labels.
  const rail = collapsed && !open
  const hide = rail ? 'lg:hidden' : 'opacity-100'
  const nav = navFor(role)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    Users: route.startsWith('accounts'),
  })
  const [flashingChild, setFlashingChild] = useState<Route | null>(null)
  const flashTimerRef = useRef<number | null>(null)
  useEffect(() => {
    if (route.startsWith('accounts')) setExpanded((e) => ({ ...e, Users: true }))
  }, [route])
  useEffect(() => () => {
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
  }, [])

  const triggerUsersChildFlash = (targetRoute: Route) => {
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
    setFlashingChild(targetRoute)
    flashTimerRef.current = window.setTimeout(() => {
      setFlashingChild((cur) => (cur === targetRoute ? null : cur))
      flashTimerRef.current = null
    }, 550)
  }

  const canonicalActiveRoute = route.startsWith('module-')
    ? (resolveOperationsRoute(route).canonicalRoute as Route)
    : route

  const isActive = (item: NavItem) =>
    item.route === route ||
    item.route === canonicalActiveRoute ||
    (item.route?.startsWith('settings') && route.startsWith('settings')) ||
    item.children?.some((c) => c.route === route || c.route === canonicalActiveRoute)

  const row = 'flex w-full items-center gap-2 overflow-hidden whitespace-nowrap rounded-md px-[11px] py-[10px] text-[14px] leading-5 transition-colors duration-150'
  const drawer = useOverlayPresence(open, drawerAnim === 'transform' ? 300 : 200)

  return (
    <aside
      data-drawer-anim={drawerAnim}
      data-drawer-pos={drawerPos}
      className={cx(
        'app-sidebar left-[calc(14px+env(safe-area-inset-left))] top-[calc(85px+env(safe-area-inset-top))] z-40 flex w-[220px] flex-col overflow-hidden rounded-[14px] border border-edge not-dark:bg-nav pb-5 lg:sticky lg:bottom-auto lg:left-auto lg:top-[85px] lg:z-0 lg:h-[calc(100vh-100px)] lg:translate-x-0 lg:opacity-100 lg:pointer-events-auto lg:transition-[width] lg:duration-300 lg:ease-[cubic-bezier(0.4,0,0.2,1)]',
        drawerPos === 'absolute'
          ? 'absolute max-h-[calc(100dvh-100px-env(safe-area-inset-top)-env(safe-area-inset-bottom))]'
          : 'fixed bottom-[calc(15px+env(safe-area-inset-bottom))]',
        collapsed ? 'lg:w-[60px]' : 'lg:w-[220px]',
        drawerAnim === 'transform'
          ? cx('transition-[transform,width] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]', drawer.visible ? 'translate-x-0' : '-translate-x-[110%]')
          : cx('transition-opacity duration-200 ease-out', drawer.visible ? 'opacity-100' : 'pointer-events-none opacity-0'),
        !drawer.rendered && 'max-lg:hidden',
      )}
    >
      <div className="pointer-events-none absolute inset-0 dark:hidden" style={{ backgroundImage: 'radial-gradient(800px 2900px at 0% 0%, rgba(205,205,205,0.04) 0%, rgba(205,205,205,0) 30%, rgba(0,0,0,0) 70%)' }} />
      <nav className={cx("relative flex flex-1", rail ? "w-[220px] lg:w-[60px] lg:items-center lg:px-0 lg:pt-4" : "w-[220px]", " flex-col gap-1 overflow-y-auto overflow-x-hidden px-2 pb-4 pt-2")}>
        {nav.map((group) => (
          <div key={group.section || 'primary'} className={cx("flex flex-col gap-1", rail && "lg:w-full lg:items-center lg:gap-1")}>
            {group.section && (
              <div className={cx("relative flex min-h-[30px] items-end", rail && "lg:w-full lg:min-h-[28px] lg:justify-center")}>
                <span className={cx('px-[6px] pb-1 text-[11px] font-semibold uppercase tracking-[0.02em] text-muted-foreground transition-opacity duration-200', hide)}>{group.section}</span>
                <span className={cx('absolute left-1/2 top-1/2 hidden h-px w-[20px] -translate-x-1/2 rounded bg-fg/20 transition-opacity duration-200 lg:block', rail ? 'opacity-100' : 'opacity-0')} />
              </div>
            )}
            {group.items.map((item) => {
              const active = isActive(item)
              const isOpen = !!expanded[item.label] && !rail
              return (
                <div key={item.label}>
                  <Tooltip content={item.label} side="right" disabled={!rail}>
                    <button
                      onClick={() => {
                        if (item.children && rail) {
                          setExpanded((e) => ({ ...e, [item.label]: true }))
                          onExpand()
                        }
                        else if (item.children) setExpanded((e) => ({ ...e, [item.label]: !e[item.label] }))
                        else if (item.route) {
                          if (item.route === 'module-dispatch-returns') {
                            setOperationsNavigationContext({ eventId: undefined, subView: undefined }, { merge: false })
                          } else if (role === 'Ground Crew' && item.route === 'module-events') {
                            setOperationsNavigationContext({ eventId: undefined, jobId: undefined, groundCrewOperation: 'overview' }, { merge: false })
                          }
                          go(item.route)
                        }
                      }}
                      aria-expanded={item.children ? isOpen : undefined}
                      className={cx(
                        row,
                        rail && 'lg:mx-auto lg:size-11 lg:justify-center lg:rounded-[10px] lg:p-0',
                        active ? 'bg-[#f5f5f5] text-foreground dark:bg-fg/[0.18]' : 'text-muted-foreground hover:bg-[#f5f5f5]/80 hover:text-foreground dark:hover:bg-fg/[0.06]',
                      )}
                    >
                      <item.icon size={rail ? 18 : 20} strokeWidth={1.6} className="shrink-0" />
                      <span className={cx('flex-1 text-left transition-opacity duration-200', hide)}>{item.label}</span>
                      {item.children && (
                        <ChevronRight size={16} className={cx('shrink-0 transition-[transform,opacity] duration-200', isOpen && 'rotate-90', hide)} />
                      )}
                    </button>
                  </Tooltip>
                  {item.children && (
                    <div className={cx('grid transition-[grid-template-rows,opacity] duration-300 ease-out', isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
                      <div className="overflow-hidden">
                        <div className="relative ml-8 flex flex-col py-2 pl-[3px] before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-px before:bg-fg/[0.08]">
                          {item.children.map((c) => {
                            const isUsersChild = item.label === 'Users'
                            const isCurrent = route === c.route
                            const isFlashing = isUsersChild && flashingChild === c.route
                            return (
                              <button
                                key={c.route}
                                type="button"
                                tabIndex={isOpen ? 0 : -1}
                                aria-current={isCurrent ? 'page' : undefined}
                                onClick={() => {
                                  if (isUsersChild) triggerUsersChildFlash(c.route)
                                  go(c.route)
                                }}
                                className={cx(
                                  'relative flex h-10 w-full cursor-pointer items-center gap-[11px] rounded-none pl-[13px] pr-2.5 text-[14px] leading-5 outline-none transition-[background-color,color] duration-300 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-fg/30',
                                  isUsersChild
                                    ? cx(
                                      'before:pointer-events-none before:absolute before:top-1 before:bottom-1 before:-left-[3px] before:w-px before:bg-foreground before:transition-opacity before:duration-300',
                                      isFlashing ? 'bg-[#f5f5f5] before:opacity-100 dark:bg-fg/[0.07]' : 'bg-transparent before:opacity-0',
                                      isCurrent || isFlashing ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
                                    )
                                    : isCurrent
                                      ? 'font-medium text-foreground before:absolute before:top-1 before:bottom-1 before:-left-[3px] before:w-px before:bg-foreground'
                                      : 'text-muted-foreground hover:text-foreground',
                                )}
                              >
                                <c.icon size={16} strokeWidth={1.6} className="shrink-0" />
                                {c.label}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </nav>
      <div className={cx("relative border-t border-edge px-2 pt-3", rail ? "w-[220px] lg:flex lg:w-[60px] lg:justify-center lg:px-0" : "w-[220px]")}>
        <Tooltip content="Logout" side="right" disabled={!rail}>
          <button onClick={onLogout} className={cx(row, rail && 'lg:mx-auto lg:size-11 lg:justify-center lg:rounded-[10px] lg:p-0', 'text-muted-foreground hover:bg-red-500/10 hover:text-destructive focus-visible:bg-red-500/10 focus-visible:text-destructive active:bg-red-500/10 active:text-destructive dark:hover:bg-fg/20 dark:focus-visible:bg-fg/20 dark:active:bg-fg/20')}>
            <span className="grid size-5 shrink-0 place-items-center"><LogOut size={18} strokeWidth={1.6} /></span>
            <span className={cx('transition-opacity duration-200', hide)}>Logout</span>
          </button>
        </Tooltip>
      </div>
    </aside>
  )
}

function useClickOutside(onOut: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  const extraRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const h = (e: MouseEvent) => {
      const target = e.target as Node
      const inPrimary = ref.current?.contains(target) ?? false
      const inExtra = extraRef.current?.contains(target) ?? false
      if ((ref.current || extraRef.current) && !inPrimary && !inExtra) onOut()
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [onOut])
  return [ref, extraRef] as const
}

type AccountNotification = {
  id: number
  title: string
  body: string
  time: string
  unread: boolean
  dot: string
}

function TopBar({ account, route, dark, setDark, onMenu, go, onLogout, palette, setPalette }: { account: Account; route: Route; dark: boolean; setDark: (v: boolean) => void; onMenu: () => void; go: (r: Route) => void; onLogout: () => void; palette: boolean; setPalette: (v: boolean | ((prev: boolean) => boolean)) => void }) {
  const [menu, setMenu] = useState<null | 'bell' | 'user'>(null)
  const [notes, setNotes] = useState<AccountNotification[]>([])
  const opsState = useOperationsStore()
  const navCtx = useOperationsNavigationContext()
  const crewIdentity = { accountId: account.id, email: account.email }
  const isGroundCrew = account.role === 'Ground Crew'
  const isSettingsRoute = route.startsWith('settings')
  const [gcReadIds, setGcReadIds] = useState<Set<string>>(() =>
    isGroundCrew ? getNotificationReadSet(crewIdentity) : new Set(),
  )
  const gcNotifications = isGroundCrew
    ? getGroundCrewWorkspaceData(opsState, crewIdentity).notifications
    : []
  const unread = isGroundCrew
    ? gcNotifications.filter((n) => !gcReadIds.has(n.id)).length
    : notes.filter((n) => n.unread).length
  const [gcSettingsView, setGcSettingsView] = useState<string>(() =>
    typeof window !== 'undefined' && window.history.state?.gcSettings
      ? String(window.history.state.gcSettings)
      : route,
  )
  useEffect(() => {
    if (!isGroundCrew) return
    const syncFromHistory = () => {
      const next = window.history.state?.gcSettings
      setGcSettingsView(typeof next === 'string' ? next : route)
    }
    const onSettingsView = (event: Event) => {
      const view = (event as CustomEvent<{ view?: string }>).detail?.view
      if (view) setGcSettingsView(view)
    }
    syncFromHistory()
    window.addEventListener('popstate', syncFromHistory)
    window.addEventListener('crew:settings-view', onSettingsView)
    return () => {
      window.removeEventListener('popstate', syncFromHistory)
      window.removeEventListener('crew:settings-view', onSettingsView)
    }
  }, [isGroundCrew, route])
  const gcMobileTitle = (() => {
    if (route === 'overview') return 'Home'
    if (route === 'module-calendar') return 'Calendar'
    if (route === 'module-profile') return 'Profile'
    if (route.startsWith('settings')) {
      const activeSettings = gcSettingsView === 'menu' ? 'menu' : route
      if (activeSettings === 'settings-profile') return 'Profile'
      if (activeSettings === 'settings-security') return 'Security'
      if (activeSettings === 'settings-app') return 'App Settings'
      return 'Settings'
    }
    const op = navCtx.groundCrewOperation
    if (op === 'loading') return 'Dispatch Loading'
    if (op === 'venue-arrival') return 'Venue Arrival'
    if (op === 'pullout') return 'Post-Event Pull-Out'
    if (op === 'return-audit') return 'Warehouse Arrival'
    if (op === 'attendance') return 'Attendance'
    if (op === 'evidence') return 'Production'
    if (op === 'event' && navCtx.eventId) return 'Event'
    return 'Events'
  })()
  const [ref, gcMobileHeaderRef] = useClickOutside(() => setMenu(null))
  const gcLargeTitleRef = useRef<HTMLDivElement>(null)
  const [gcCollapsed, setGcCollapsed] = useState(false)
  useEffect(() => {
    if (!isGroundCrew) {
      setGcCollapsed(false)
      return
    }
    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    const applyScrollState = (scrollTop: number) => {
      const collapsed = scrollTop >= 28
      setGcCollapsed((prev) => (prev === collapsed ? prev : collapsed))
      const el = gcLargeTitleRef.current
      if (el) {
        if (reducedMotionQuery.matches) {
          el.style.opacity = collapsed ? '0' : '1'
        } else {
          const progress = Math.min(1, Math.max(0, scrollTop / 24))
          el.style.opacity = String(1 - progress)
        }
      }
    }
    const readScrollTop = (scrollTarget?: EventTarget | null): number => {
      const anchor = gcMobileHeaderRef.current
      if (
        scrollTarget instanceof HTMLElement &&
        scrollTarget !== document.documentElement &&
        scrollTarget !== document.body &&
        anchor &&
        scrollTarget.contains(anchor)
      ) {
        return Math.max(0, scrollTarget.scrollTop)
      }
      let parent = anchor?.parentElement ?? null
      while (parent && parent !== document.body && parent !== document.documentElement) {
        const { overflowY } = window.getComputedStyle(parent)
        if (
          (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
          parent.scrollHeight > parent.clientHeight
        ) {
          return Math.max(0, parent.scrollTop)
        }
        parent = parent.parentElement
      }
      return Math.max(
        0,
        window.scrollY || document.scrollingElement?.scrollTop || document.documentElement.scrollTop || 0,
      )
    }
    const onScroll = (event: Event) => {
      const target = event.target
      const anchor = gcMobileHeaderRef.current
      if (
        target &&
        target !== document &&
        target !== window &&
        target !== document.documentElement &&
        target !== document.body &&
        !(target instanceof HTMLElement && anchor && target.contains(anchor))
      ) {
        return
      }
      applyScrollState(readScrollTop(target))
    }
    const syncNow = () => applyScrollState(readScrollTop())
    syncNow()
    const raf = requestAnimationFrame(syncNow)
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    window.addEventListener('resize', syncNow, { passive: true })
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', syncNow)
    }
  }, [isGroundCrew, route, navCtx.groundCrewOperation, navCtx.eventId, navCtx.jobId, gcSettingsView])
  useCloseOnOverlay((root) => { setMenu(null); if (!root?.querySelector('[data-command-palette]')) setPalette(false) })
  useEffect(() => { setMenu(null) }, [route])
  useEffect(() => {
    setNotes([])
    setGcReadIds(isGroundCrew ? getNotificationReadSet(crewIdentity) : new Set())
  }, [account.id, account.email, isGroundCrew])
  useEffect(() => {
    if (!isGroundCrew) return
    const open = () => setMenu('bell')
    const sync = () => setGcReadIds(getNotificationReadSet(crewIdentity))
    window.addEventListener('crew:updates', open)
    window.addEventListener('crew:read', sync)
    return () => {
      window.removeEventListener('crew:updates', open)
      window.removeEventListener('crew:read', sync)
    }
  }, [account.id, account.email, isGroundCrew])
  const markAllGcRead = () => {
    const next = new Set(gcNotifications.map((n) => n.id))
    setGcReadIds(next)
    saveNotificationReadSet(crewIdentity, next)
  }
  const markOneGcRead = (id: string) => {
    const current = getNotificationReadSet(crewIdentity)
    if (current.has(id)) return
    current.add(id)
    setGcReadIds(current)
    saveNotificationReadSet(crewIdentity, current)
  }
  useEffect(() => {
    if (!isGroundCrew) return
    const onMarkRead = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id
      if (id) markOneGcRead(id)
    }
    window.addEventListener('crew:mark-read', onMarkRead)
    return () => window.removeEventListener('crew:mark-read', onMarkRead)
  }, [account.id, account.email, isGroundCrew])
  const menuBackdrop = useOverlayPresence(menu === 'user', 200)
  const name = accountName(account)
  const ini = initials(name)
  const accountMenuLabel = account.role === 'Warehouse Operations Manager' && account.firstName === 'Warehouse Operations'
    ? 'Warehouse'
    : account.firstName

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (document.querySelector('[aria-modal="true"]')) return
        e.preventDefault()
        setPalette((p) => !p)
      }
      if (e.key === 'Escape') setMenu(null)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  const toggle = (m: typeof menu) => setMenu((cur) => (cur === m ? null : m))
  const chip = 'border border-edge bg-chip text-foreground transition-colors duration-150 not-dark:hover:bg-[#eef2f6] dark:hover:brightness-110'
  const topbarChip = 'border border-transparent bg-field text-foreground transition-colors hover:bg-fg/8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:border-white/5 dark:bg-chip dark:hover:bg-elev'
  const pop = 'absolute right-0 top-[calc(100%+8px)] z-[100] max-h-[calc(100dvh-88px)] max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-xl border border-line bg-card text-foreground shadow-xl animate-pop [&_button]:outline-none [&_button:focus-visible]:bg-fg/10 [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-inset [&_button:focus-visible]:ring-fg/30 [&_button:disabled]:cursor-default [&_button:disabled]:opacity-60'
  const menuKeys = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not([aria-disabled="true"])'))
    if (!buttons.length) return
    e.preventDefault()
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next].focus()
  }

  const bellPopover = menu === 'bell' && (
    <div onKeyDown={menuKeys} className={cx(pop, 'w-[340px]')}>
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <span className="text-[14px] font-semibold">
          Notifications{unread > 0 ? ` (${unread})` : ''}
        </span>
        {unread > 0 && (
          <button
            onClick={() =>
              isGroundCrew
                ? markAllGcRead()
                : setNotes((ns) => ns.map((n) => ({ ...n, unread: false })))
            }
            className="text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Mark all read
          </button>
        )}
      </div>
      <ul className="max-h-[340px] divide-y divide-line overflow-y-auto">
        {isGroundCrew ? (
          gcNotifications.length === 0 ? (
            <li className="px-4 py-10 text-center text-[13px] text-muted-foreground">
              No notifications yet
            </li>
          ) : (
            gcNotifications.map((n) => {
              const itemUnread = !gcReadIds.has(n.id)
              const dotClass =
                n.tone === 'danger'
                  ? 'bg-danger'
                  : n.tone === 'warning'
                    ? 'bg-amber-500'
                    : n.tone === 'success'
                      ? 'bg-emerald-500'
                      : 'bg-sky-500'
              return (
                <li
                  key={n.id}
                  className={cx(
                    'group relative flex gap-2.5 px-4 py-3 transition-colors',
                    itemUnread ? 'bg-chip/60' : 'hover:bg-chip/40',
                  )}
                >
                  <span className={cx('mt-1.5 size-1.5 shrink-0 rounded-full', itemUnread ? dotClass : 'bg-transparent')} />
                  <div className="min-w-0 flex-1">
                    <p className="pr-8 text-[13px] font-semibold leading-snug">{n.title}</p>
                    <p className="mt-0.5 text-[12px] leading-[18px] whitespace-pre-line text-muted-foreground">{n.detail}</p>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-muted-foreground">
                        {n.timestamp ? fmtStamp(n.timestamp) : ''}
                      </span>
                      {n.actionTarget && (
                        <button
                          type="button"
                          onClick={() => {
                            markOneGcRead(n.id)
                            go(n.actionTarget!.route as Route)
                            const op = n.actionTarget!.op
                            setOperationsNavigationContext(
                              {
                                eventId: n.actionTarget!.eventId,
                                jobId: n.actionTarget!.jobId,
                                groundCrewOperation: op === 'arrival' ? 'venue-arrival' : op,
                              },
                              { merge: false },
                            )
                            setMenu(null)
                          }}
                          className="rounded-md border border-edge bg-elev px-2.5 py-1 text-[11px] font-semibold text-foreground transition-colors hover:bg-fg/10"
                        >
                          Open
                        </button>
                      )}
                    </div>
                  </div>
                  {itemUnread && (
                    <div className="absolute right-3 top-2.5">
                      <button
                        aria-label="Mark as read"
                        onClick={() => markOneGcRead(n.id)}
                        className="grid size-5 place-items-center rounded-full bg-elev text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <Check size={11} />
                      </button>
                    </div>
                  )}
                </li>
              )
            })
          )
        ) : (
          <>
            {notes.map((n) => (
              <li key={n.id} className={cx('group relative flex gap-2.5 px-4 py-3 transition-colors', n.unread ? 'bg-chip/60' : 'hover:bg-chip/40')}>
                <span className={cx('mt-1.5 size-1.5 shrink-0 rounded-full', n.dot)} />
                <div className="min-w-0 flex-1 pr-12">
                  <p className="text-[13px] font-semibold leading-snug">{n.title}</p>
                  <p className="mt-0.5 text-[12px] leading-[18px] text-muted-foreground">{n.body}</p>
                  <p className="mt-1.5 text-[11px] text-muted-foreground">{n.time}</p>
                </div>
                <div className="absolute right-3 top-2.5 flex gap-1">
                  {n.unread && (
                    <button aria-label="Mark as read" onClick={() => setNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, unread: false } : x)))} className="grid size-5 place-items-center rounded-full bg-elev text-muted-foreground transition-colors hover:text-foreground">
                      <Check size={11} />
                    </button>
                  )}
                  <button aria-label="Dismiss" onClick={() => setNotes((ns) => ns.filter((x) => x.id !== n.id))} className="grid size-5 place-items-center rounded-full bg-elev text-muted-foreground transition-colors hover:text-foreground">
                    <X size={11} />
                  </button>
                </div>
              </li>
            ))}
            {notes.length === 0 && <li className="px-4 py-10 text-center text-[13px] text-muted-foreground">No notifications yet</li>}
          </>
        )}
      </ul>
    </div>
  )

  return (
    <>
      {/* User menu backdrop (bell opens as a popover without page dimming) */}
      {menuBackdrop.rendered && (
        <div
          aria-hidden="true"
          className={cx(
            'fixed inset-0 z-30 transition-opacity duration-200',
            dark ? 'bg-black/20' : 'bg-transparent',
            menuBackdrop.visible ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
        />
      )}
      {isGroundCrew && !route.startsWith('settings') && (
        <>
          <header
            ref={gcMobileHeaderRef}
            className={cx(
              'sticky top-0 z-40 w-full border-b transition-[background-color,border-color,backdrop-filter] duration-200 ease-out motion-reduce:transition-none lg:hidden',
              gcCollapsed
                ? 'border-black/[0.07] bg-bg/80 backdrop-blur-xl supports-[not(backdrop-filter:blur(1px))]:bg-bg/95 dark:border-white/[0.08] dark:bg-[#0b0b0b]/78 dark:supports-[not(backdrop-filter:blur(1px))]:bg-[#0b0b0b]/95'
                : 'border-transparent bg-transparent',
            )}
            style={{
              paddingTop: 'calc(8px + env(safe-area-inset-top, 0px))',
            }}
          >
            <div
              aria-hidden="true"
              className={cx(
                'pointer-events-none absolute inset-x-0 top-0 bg-bg transition-opacity duration-150 motion-reduce:transition-none',
                gcCollapsed ? 'opacity-0' : 'opacity-100',
              )}
              style={{ height: 'calc(8px + env(safe-area-inset-top, 0px))' }}
            />
            <div
              className="relative flex h-12 w-full items-center"
              style={{
                paddingLeft: route.startsWith('settings')
                  ? 'calc(14px + env(safe-area-inset-left, 0px))'
                  : 'calc(17px + env(safe-area-inset-left, 0px))',
                paddingRight: route.startsWith('settings')
                  ? 'calc(16px + env(safe-area-inset-right, 0px))'
                  : 'calc(19px + env(safe-area-inset-right, 0px))',
              }}
            >
              <span
                aria-hidden={!gcCollapsed}
                className={cx(
                  'pointer-events-none absolute inset-x-14 truncate text-center text-[20px] font-semibold leading-9 tracking-[-0.015em] text-foreground transition-[opacity,transform] duration-200 ease-out motion-reduce:translate-y-0 motion-reduce:transition-none',
                  gcCollapsed ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0',
                )}
              >
                {gcMobileTitle}
              </span>
              <div className="relative ml-auto shrink-0">
                <button
                  type="button"
                  onClick={() => toggle('bell')}
                  aria-label="Notifications"
                  aria-expanded={menu === 'bell'}
                  className={cx('relative grid size-9 place-items-center rounded-full', chip)}
                >
                  <Bell size={17} />
                  {unread > 0 && (
                    <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-[#f87171] px-1 text-[10px] font-semibold leading-none text-white">
                      {unread}
                    </span>
                  )}
                </button>
                {bellPopover}
              </div>
            </div>
          </header>
          <div
            ref={gcLargeTitleRef}
            aria-hidden={gcCollapsed}
            className="pointer-events-none relative z-10 will-change-[opacity] lg:hidden"
            style={{
              marginTop: '-44px',
              minHeight: '44px',
              paddingBottom: '4px',
              paddingLeft: route.startsWith('settings')
                ? 'calc(14px + env(safe-area-inset-left, 0px))'
                : 'calc(17px + env(safe-area-inset-left, 0px))',
              paddingRight: route.startsWith('settings')
                ? 'calc(64px + env(safe-area-inset-right, 0px))'
                : 'calc(67px + env(safe-area-inset-right, 0px))',
            }}
          >
            <div className="flex min-h-[40px] items-center">
              <span className="block break-words text-[clamp(26px,7.5vw,32px)] font-bold leading-[1.15] tracking-[-0.025em] text-foreground">
                {gcMobileTitle}
              </span>
            </div>
          </div>
        </>
      )}
      <div
        className={cx(
          'sticky top-0 z-40 bg-bg pb-[10px] pr-[calc(15px+env(safe-area-inset-right))] lg:pr-[calc(20px+env(safe-area-inset-right))]',
          isGroundCrew && 'hidden lg:block',
        )}
        style={{
          paddingTop: 'calc(10px + env(safe-area-inset-top))',
          paddingLeft: 'calc(15px + env(safe-area-inset-left))',
        }}
      >
        <header ref={ref} className="app-topbar relative flex h-14 items-center rounded-2xl border border-transparent bg-panel lg:h-16">
          <div className="flex w-full items-center justify-between gap-3 px-3 lg:pr-6">
            <div className="flex min-w-0 items-center gap-2.5">
              <button onClick={onMenu} aria-label="Toggle sidebar" className={cx('grid size-8 shrink-0 place-items-center rounded-full [&>svg]:text-muted-foreground', topbarChip)}>
                <Menu size={16} />
              </button>
              <Logo />
            </div>
            <div className="flex shrink-0 items-center gap-3 sm:gap-4">
              <button onClick={() => setPalette(true)} className={cx('hidden h-8 w-52 items-center justify-between rounded-full px-3 text-[14px] md:flex', topbarChip)}>
                <span className="flex items-center gap-2 text-muted-foreground"><Search size={16} aria-hidden /> Search...</span>
                <kbd className="rounded-md border border-line bg-panel px-1.5 py-0.5 font-mono text-[10px] leading-[14px] text-muted-foreground">Ctrl+K</kbd>
              </button>
              <div className="flex items-center gap-2 sm:gap-3">
                <button onClick={() => setDark(!dark)} aria-label="Toggle theme" className={cx('grid size-8 place-items-center rounded-full', topbarChip)}>
                  {dark ? <Sun size={16} /> : <Moon size={16} />}
                </button>
                <div className="relative">
                  <button onClick={() => toggle('bell')} aria-label="Notifications" aria-expanded={menu === 'bell'} className={cx('relative grid size-8 place-items-center rounded-full', topbarChip)}>
                    <Bell size={16} />
                    {unread > 0 && <span className="absolute -right-1 -top-1 grid size-4 place-items-center rounded-full bg-[#f87171] text-[12px] leading-4 text-white">{unread}</span>}
                  </button>
                  {bellPopover}
                </div>
                <div className="relative">
                  <button onClick={() => toggle('user')} aria-expanded={menu === 'user'} aria-haspopup="menu" className={cx('flex h-8 items-center gap-2 rounded-full pl-1 pr-2', topbarChip)}>
                    <span className="grid size-6 place-items-center rounded-full border border-line bg-panel text-[10px] font-medium text-foreground dark:border-white/10 dark:bg-[#3c3d41]" aria-hidden>{ini}</span>
                    <span className="hidden max-w-[160px] truncate text-[14px] font-semibold sm:inline">{accountMenuLabel}</span>
                    <span className="sr-only">Account menu for {name}</span>
                    <ChevronDown size={16} className={cx('text-muted-foreground transition-transform duration-200', menu === 'user' && 'rotate-180')} />
                  </button>
                  {menu === 'user' && (
                    <div
                      onKeyDown={menuKeys}
                      className={cx(
                        'absolute right-0 top-[calc(100%+8px)] z-[100] w-64 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-88px)] overflow-y-auto overscroll-contain rounded-xl border text-foreground animate-pop [&_button]:outline-none [&_button:focus-visible]:bg-fg/10 [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-inset [&_button:focus-visible]:ring-fg/30 [&_button:disabled]:cursor-default [&_button:disabled]:opacity-60',
                        dark
                          ? 'border-white/[0.08] bg-[#191919] shadow-[0_16px_40px_-4px_rgba(0,0,0,0.55)]'
                          : 'border-black/[0.08] bg-[#fcfcfd] shadow-[0_10px_28px_-4px_rgba(0,0,0,0.08),0_2px_8px_-2px_rgba(0,0,0,0.04)]',
                      )}
                    >
                      <div className={cx('flex items-center gap-3 border-b px-4 py-3', dark ? 'border-white/[0.06]' : 'border-black/[0.06]')}>
                        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#3c3d41] text-[13px] font-semibold text-white" aria-hidden>{ini}</span>
                        <div className="min-w-0">
                          <p className="truncate text-[15px] font-semibold leading-tight">{name}</p>
                          <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{account.email}</p>
                        </div>
                      </div>
                      <div className="py-1.5">
                        {(
                          [
                            ['Profile', UserRound, 'settings-profile'],
                            ['Settings', Settings, 'settings-app'],
                          ] as const
                        ).map(([l, Icon, r]) => (
                          <button key={l} onClick={() => (go(r), setMenu(null))} className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-[14px] transition-colors hover:bg-chip">
                            <Icon size={14} /> {l}
                          </button>
                        ))}
                      </div>
                      <div className={cx('border-t py-1.5', dark ? 'border-white/[0.06]' : 'border-black/[0.06]')}>
                        <button onClick={() => (setMenu(null), onLogout())} className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-[14px] text-[#f87171] transition-colors hover:bg-chip">
                          <LogOut size={14} /> Logout
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </header>
      </div>
      <CommandPalette role={account.role} open={palette} onClose={() => setPalette(false)} go={go} />
    </>
  )
}

// Lets pages (e.g. the Create User drawer) temporarily collapse the sidebar to its icon rail.
export const ShellContext = createContext<{ setCollapsed: (v: boolean) => void; collapsed: boolean }>({ setCollapsed: () => { }, collapsed: false })
export const useShell = () => useContext(ShellContext)

export default function Shell({ account, route, go, dark, setDark, onLogout, children }: { account: Account; route: Route; go: (r: Route) => void; dark: boolean; setDark: (v: boolean) => void; onLogout: () => void; children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(true)
  const [palette, setPalette] = useState(false)
  const [backdropMode, setBackdropMode] = useState<'document' | 'fixed' | 'off'>(() =>
    document.documentElement.dataset.sidebarBackdrop === 'fixed'
      ? 'fixed'
      : document.documentElement.dataset.sidebarBackdrop === 'off'
        ? 'off'
        : 'document',
  )
  const [drawerAnim, setDrawerAnim] = useState<'fade' | 'transform'>(() =>
    document.documentElement.dataset.drawerAnim === 'transform' ? 'transform' : 'fade',
  )
  const [drawerPos, setDrawerPos] = useState<'fixed' | 'absolute'>(() =>
    document.documentElement.dataset.drawerPos === 'absolute' ? 'absolute' : 'fixed',
  )
  const sidebarDimmer = useOverlayPresence(mobileOpen && backdropMode !== 'off', 200)
  useEffect(() => {
    setMobileOpen(false)
  }, [route])
  useEffect(() => {
    const onMode = (e: Event) => {
      const mode = (e as CustomEvent<'document' | 'fixed' | 'off'>).detail
      if (mode === 'document' || mode === 'fixed' || mode === 'off') setBackdropMode(mode)
    }
    const onDrawer = (e: Event) => {
      const detail = (e as CustomEvent<{ anim?: 'fade' | 'transform'; pos?: 'fixed' | 'absolute' }>).detail
      if (detail?.anim) setDrawerAnim(detail.anim)
      if (detail?.pos) setDrawerPos(detail.pos)
    }
    window.addEventListener('ios-diag:backdrop', onMode)
    window.addEventListener('ios-diag:drawer', onDrawer)
    return () => {
      window.removeEventListener('ios-diag:backdrop', onMode)
      window.removeEventListener('ios-diag:drawer', onDrawer)
    }
  }, [])
  // Event Manager modules map their own class vocabulary onto the shared admin tokens;
  // the class sits on the document so their dialogs and menus pick it up too.
  const studio = account.role === 'Event Manager'
  useEffect(() => {
    if (!studio) return
    document.documentElement.classList.add('em-theme')
    return () => document.documentElement.classList.remove('em-theme')
  }, [studio])
  const isGroundCrew = account.role === 'Ground Crew'
  const isSettingsRoute = route.startsWith('settings')
  useEffect(() => {
    document.documentElement.classList.add('app-hide-page-scrollbar')
    return () => document.documentElement.classList.remove('app-hide-page-scrollbar')
  }, [])
  useEffect(() => {
    if (!isGroundCrew) return
    document.documentElement.classList.add('gc-hide-mobile-scrollbar')
    return () => document.documentElement.classList.remove('gc-hide-mobile-scrollbar')
  }, [isGroundCrew])
  const isIosMobile = useIsIosMobileDevice()
  return (
    <ShellContext.Provider value={{ collapsed, setCollapsed }}>
      <NavigationContext.Provider value={{ route, go }}>
        <div className="relative min-h-viewport bg-bg text-foreground">
          <PageScrollIndicator controlsId="app-page-content" />
          {sidebarDimmer.rendered && (
            <div
              aria-hidden="true"
              data-sidebar-dimmer={backdropMode}
              className={cx(
                backdropMode === 'fixed' ? 'fixed' : 'absolute',
                'inset-0 z-30 bg-black/50 transition-opacity duration-200 lg:hidden',
                sidebarDimmer.visible ? 'opacity-100' : 'pointer-events-none opacity-0',
              )}
              onClick={() => setMobileOpen(false)}
            />
          )}
          <TopBar
            account={account}
            route={route}
            dark={dark}
            setDark={setDark}
            go={go}
            onLogout={onLogout}
            palette={palette}
            setPalette={setPalette}
            onMenu={() => (window.innerWidth >= 1024 ? setCollapsed((c) => !c) : setMobileOpen((o) => !o))}
          />
          <div
            className={cx(
              'flex transition-[filter] duration-150',
              isGroundCrew ? 'pt-[11px] lg:pt-px' : 'pt-px',
              isGroundCrew && isIosMobile && !isSettingsRoute && 'gc-ios-shell-body',
              palette && 'blur-md pointer-events-none select-none',
            )}
            style={{
              paddingBottom: 'calc(15px + env(safe-area-inset-bottom))',
              paddingLeft: 'calc(14px + env(safe-area-inset-left))',
              paddingRight: 'calc(16px + env(safe-area-inset-right))',
            }}
          >
            <div className="lg:mr-[16px]">
              <Sidebar
                role={account.role}
                collapsed={collapsed}
                onExpand={() => setCollapsed(false)}
                route={route}
                onLogout={onLogout}
                go={(r) => {
                  go(r)
                  setMobileOpen(false)
                }}
                open={mobileOpen}
                onClose={() => setMobileOpen(false)}
                drawerAnim={drawerAnim}
                drawerPos={drawerPos}
              />
            </div>
            <div className="shell-content-height flex min-w-0 flex-1 flex-col">
              <main
                id="app-page-content"
                key={route}
                className={cx(
                  'shell-main-enter min-w-0 w-full flex-1',
                  account.role === 'Ground Crew'
                    ? cx(
                      'pt-2 lg:pt-[14px]',
                      !isSettingsRoute &&
                      (isIosMobile
                        ? 'gc-ios-main pb-[calc(6.5rem+env(safe-area-inset-bottom))] lg:pb-0'
                        : 'pb-20 lg:pb-0'),
                    )
                    : 'pt-[14px]',
                )}
              >
                {children}
              </main>
              <footer
                className={cx(
                  'mt-4 items-center justify-between rounded-xl border border-edge bg-nav px-5 py-3 text-[12px] text-muted-foreground',
                  account.role === 'Ground Crew' ? 'hidden lg:flex' : 'flex',
                )}
              >
                <span>© 2026</span>
                <span>
                  by <span className="font-bold text-foreground">Lumière</span>
                </span>
              </footer>
            </div>
          </div>
          {account.role === 'Ground Crew' && !isSettingsRoute && <GroundCrewMobileNav route={route} go={go} />}
        </div>
      </NavigationContext.Provider>
    </ShellContext.Provider>
  )
}
