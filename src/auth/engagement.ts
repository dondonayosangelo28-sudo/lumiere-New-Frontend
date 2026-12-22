/*
 * DEMO ENVIRONMENT ONLY — browser-local engagement and retention history over localStorage.
 * Records qualifying active days and months per account in this browser without modifying Session.lastActivityAt.
 */
import { DASHBOARD_TIME_ZONE } from '../dashboard/dashboardMetrics'

const ENGAGEMENT_KEY = 'lumiere.demo.engagement'
const MAX_DAY_ENTRIES = 120
const MAX_MONTH_ENTRIES = 18

interface EngagementStore {
  days: Record<string, number[]>
  months: Record<string, number[]>
}

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: DASHBOARD_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export const manilaYmd = (t: number) => dayFmt.format(t)
export const manilaYm = (t: number) => dayFmt.format(t).slice(0, 7)

const listeners = new Set<() => void>()
let revision = 0
let storageBound = false

function notify() {
  revision += 1
  for (const fn of listeners) fn()
}

function bindStorage() {
  if (storageBound || typeof window === 'undefined') return
  storageBound = true
  window.addEventListener('storage', (e) => {
    if (e.key === ENGAGEMENT_KEY || e.key === null) notify()
  })
}

export function subscribeEngagement(fn: () => void) {
  bindStorage()
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export const engagementRevision = () => revision

function readStore(): EngagementStore {
  if (typeof localStorage === 'undefined') return { days: {}, months: {} }
  try {
    const raw = localStorage.getItem(ENGAGEMENT_KEY)
    if (!raw) return { days: {}, months: {} }
    const parsed = JSON.parse(raw) as Partial<EngagementStore> | null
    return {
      days: parsed?.days && typeof parsed.days === 'object' ? parsed.days : {},
      months: parsed?.months && typeof parsed.months === 'object' ? parsed.months : {},
    }
  } catch {
    return { days: {}, months: {} }
  }
}

function pruneRecord(record: Record<string, number[]>, maxKeys: number): Record<string, number[]> {
  const keys = Object.keys(record).sort()
  if (keys.length <= maxKeys) return record
  const keep = new Set(keys.slice(keys.length - maxKeys))
  const next: Record<string, number[]> = {}
  for (const k of keys) {
    if (keep.has(k)) next[k] = record[k]
  }
  return next
}

function writeStore(store: EngagementStore) {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(ENGAGEMENT_KEY, JSON.stringify(store))
  } catch {
    /* ignore storage quota / private mode errors */
  }
  notify()
}

/** Records a qualifying day and month of app use for `accountId` in Asia/Manila. */
export function recordQualifyingEngagement(accountId: number, now = Date.now()) {
  const ymd = manilaYmd(now)
  const ym = ymd.slice(0, 7)
  const store = readStore()
  const dayList = store.days[ymd] ?? []
  const monthList = store.months[ym] ?? []
  const hasDay = dayList.includes(accountId)
  const hasMonth = monthList.includes(accountId)
  if (hasDay && hasMonth) return

  const next: EngagementStore = {
    days: hasDay ? store.days : pruneRecord({ ...store.days, [ymd]: [...dayList, accountId] }, MAX_DAY_ENTRIES),
    months: hasMonth ? store.months : pruneRecord({ ...store.months, [ym]: [...monthList, accountId] }, MAX_MONTH_ENTRIES),
  }
  writeStore(next)
}

export function getEngagementAccountsForDay(ymd: string): number[] {
  return readStore().days[ymd] ?? []
}

export function getEngagementAccountsForMonth(ym: string): number[] {
  return readStore().months[ym] ?? []
}

export function hasEngagementMonthData(ym: string): boolean {
  return (readStore().months[ym]?.length ?? 0) > 0
}
