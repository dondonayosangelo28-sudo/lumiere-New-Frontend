import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, X, File } from 'lucide-react'
import { cx } from '../ui/ui'
import type { Route } from '../../navigation'
import { canAccess, roleModules } from '../../auth/roleConfig'
import type { Role } from '../../auth/store'
import OverlayLayer from '../overlay/OverlayLayer'

const baseItems: { title: string; desc: string; tag: string; route: Route }[] = [
  { title: 'Security', desc: 'Locked accounts, login activity, and sessions', tag: 'Admin', route: 'security' },
  { title: 'Audit Logs', desc: 'Read-only account and security events', tag: 'Admin', route: 'audit-logs' },
  { title: 'Overview', desc: 'Dashboard overview with key metrics and project status', tag: 'Pages', route: 'overview' },
  { title: 'All Users', desc: 'Create, edit, and deactivate accounts', tag: 'Admin', route: 'accounts' },
  { title: 'Deleted Users', desc: 'View inactive users and reactivate accounts', tag: 'Admin', route: 'accounts-deleted' },
  { title: 'Settings', desc: 'Profile, security and application settings', tag: 'Pages', route: 'settings-profile' },
]

export default function CommandPalette({ role, open, onClose, go }: { role: Role; open: boolean; onClose: () => void; go: (r: Route) => void }) {
  // Only offer screens the signed-in role can open.
  const items = [...baseItems, ...roleModules[role].map((m) => ({ title: m.label, desc: m.description, tag: 'Modules', route: `module-${m.key}` as Route }))].filter((i) => canAccess(role, i.route))
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const list = useMemo(() => items.filter((x) => (x.title + ' ' + x.desc).toLowerCase().includes(q.toLowerCase())), [q, role])
  useEffect(() => {
    if (open) { setQ(''); setI(0); setTimeout(() => input.current?.focus(), 0) }
  }, [open])
  useEffect(() => setI(0), [q, role])
  if (!open) return null
  const choose = (n: number) => { const it = list[n]; if (it) { go(it.route); onClose() } }
  return (
    <OverlayLayer panelRef={panel} onClose={onClose} className="fixed inset-0 flex items-start justify-center px-4 pt-[calc(82px+env(safe-area-inset-top))]">
      <div className="absolute inset-0" onMouseDown={onClose} aria-hidden />
      <div
        ref={panel}
        data-command-palette
        role="dialog"
        aria-modal="true"
        aria-label="Search navigation"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onClose() }
          else if (e.key === 'ArrowDown') { e.preventDefault(); setI((v) => Math.min(list.length - 1, v + 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setI((v) => Math.max(0, v - 1)) }
          else if (e.key === 'Enter') choose(i)
        }}
        className="relative flex h-fit max-h-[calc(100dvh-104px)] w-[540px] max-w-full flex-col overflow-hidden rounded-xl border border-line bg-card text-foreground shadow-[0_20px_50px_rgba(15,23,42,0.14)] outline-none animate-fade-up dark:shadow-[0_24px_60px_rgba(0,0,0,0.75)]"
      >
        <div className="search-control flex h-12 items-center gap-2.5 border-b border-line bg-field px-4">
          <Search size={16} className="shrink-0 text-muted-foreground" />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search for anything..."
            className="flex-1 bg-transparent text-[14px] text-foreground outline-none placeholder:text-muted-foreground/70"
          />
          <button
            onClick={onClose}
            aria-label="Close"
            className="grid size-6 place-items-center rounded-full bg-elev text-muted-foreground transition-colors hover:bg-line hover:text-foreground"
          >
            <X size={13} />
          </button>
        </div>
        <div className="max-h-[380px] space-y-1 overflow-y-auto p-2">
          {list.length === 0 && <p className="px-4 py-10 text-center text-[13px] text-muted-foreground">No results found.</p>}
          {list.map((it, n) => (
            <button
              key={it.title}
              onMouseEnter={() => setI(n)}
              onClick={() => choose(n)}
              className={cx(
                'flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors',
                n === i ? 'border-line bg-elev dark:border-[#5c5c60] dark:bg-[#3b3b3e]' : 'border-transparent hover:bg-elev/70 dark:hover:bg-white/[0.04]',
              )}
            >
              <span
                className={cx(
                  'grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground',
                  n === i ? 'bg-card text-foreground ring-1 ring-line dark:bg-[#4b4b4f] dark:text-muted-foreground dark:ring-0' : 'bg-field dark:bg-[#2a2a2d]',
                )}
              >
                <File size={15} strokeWidth={1.75} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-semibold leading-5 text-foreground">{it.title}</span>
                <span className="block truncate text-[12px] leading-4 text-muted-foreground">{it.desc}</span>
              </span>
              <span className="shrink-0 text-[11px] font-medium text-muted-foreground">{it.tag}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center justify-between border-t border-line bg-field px-4 py-2 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-4">
            {[['↑↓', 'to navigate'], ['↵', 'to select'], ['esc', 'to close']].map(([k, l]) => (
              <span key={l} className="flex items-center gap-1.5">
                <kbd className="rounded border border-line bg-card px-1.5 py-0.5 font-mono text-[10px] leading-3.5 text-muted-foreground">{k}</kbd>
                {l}
              </span>
            ))}
          </span>
          <span>Search by Lumière</span>
        </div>
      </div>
    </OverlayLayer>
  )
}
