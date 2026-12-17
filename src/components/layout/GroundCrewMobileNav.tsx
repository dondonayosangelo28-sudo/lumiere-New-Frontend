import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { CalendarDays, ClipboardCheck, Home, UserRound } from 'lucide-react'
import { cx } from '../ui/ui'
import type { Route } from '../../navigation'
import { resolveOperationsRoute, setOperationsNavigationContext } from '../../operations/navigation-context'

export function isIosMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

function subscribeViewportChanges(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener('resize', onStoreChange)
  window.addEventListener('orientationchange', onStoreChange)
  return () => {
    window.removeEventListener('resize', onStoreChange)
    window.removeEventListener('orientationchange', onStoreChange)
  }
}

export function useIsIosMobileDevice(): boolean {
  return useSyncExternalStore(subscribeViewportChanges, isIosMobileDevice, () => false)
}

export default function GroundCrewMobileNav({
  route,
  go,
}: {
  route: Route
  go: (r: Route) => void
}) {
  const canonical = route.startsWith('module-')
    ? resolveOperationsRoute(route).canonicalRoute
    : route

  const items: { label: string; route: Route; icon: typeof Home; match: (r: string) => boolean }[] = [
    { label: 'Home', route: 'overview', icon: Home, match: (r) => r === 'overview' },
    { label: 'Events', route: 'module-events', icon: ClipboardCheck, match: (r) => r === 'module-events' },
    { label: 'Calendar', route: 'module-calendar', icon: CalendarDays, match: (r) => r === 'module-calendar' },
    { label: 'Profile', route: 'module-profile', icon: UserRound, match: (r) => r === 'module-profile' || r.startsWith('settings') },
  ]

  const activeIndex = Math.max(
    0,
    items.findIndex((item) => item.match(canonical)),
  )

  const isIos = useIsIosMobileDevice()
  const indicatorRef = useRef<HTMLSpanElement>(null)
  const [highlightedIndex, setHighlightedIndex] = useState(activeIndex)

  useEffect(() => {
    indicatorRef.current?.getBoundingClientRect()
    setHighlightedIndex(activeIndex)
  }, [activeIndex])

  const handleSelect = (targetRoute: Route) => {
    if (targetRoute === 'module-events') {
      setOperationsNavigationContext(
        { eventId: undefined, jobId: undefined, groundCrewOperation: 'overview' },
        { merge: false },
      )
    }
    go(targetRoute)
  }

  if (isIos) {
    return (
      <nav
        aria-label="Ground Crew bottom navigation"
        className="gc-ios-pill-nav lg:hidden"
      >
        <span
          ref={indicatorRef}
          className="gc-ios-pill-indicator"
          aria-hidden="true"
          style={{ '--nav-index': highlightedIndex } as CSSProperties}
        />
        {items.map((item) => {
          const active = item.match(canonical)
          return (
            <button
              key={item.route}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => handleSelect(item.route)}
              className={cx('gc-ios-pill-item', active && 'is-active')}
            >
              <span className="gc-ios-pill-icon-wrap">
                <item.icon size={24} strokeWidth={active ? 2 : 1.75} aria-hidden />
              </span>
              <span className="gc-ios-pill-label">{item.label}</span>
            </button>
          )
        })}
      </nav>
    )
  }

  return (
    <nav
      aria-label="Ground Crew bottom navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-nav/95 backdrop-blur-xl lg:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className="mx-auto grid max-w-md grid-cols-4">
        {items.map((item) => {
          const active = item.match(canonical)
          return (
            <button
              key={item.route}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => handleSelect(item.route)}
              className={cx(
                'flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium transition-colors',
                active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <item.icon size={18} strokeWidth={active ? 2 : 1.6} aria-hidden />
              <span>{item.label}</span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}
