/*
 * DEMO ENVIRONMENT ONLY — browser-local tab presence over localStorage.
 * Tracks open Lumiere tabs in this browser without modifying Session.lastActivityAt.
 */
import { randomId } from './store'

const PRESENCE_KEY = 'lumiere.demo.presence'

/** Background tabs are commonly throttled to 60s; 75s tolerates delayed timers. */
export const PRESENCE_HEARTBEAT_MS = 15_000
export const PRESENCE_TTL_MS = 75_000

export interface PresenceRecord {
  accountId: number
  sessionId: string
  lastSeenAt: number
}

type PresenceMap = Record<string, PresenceRecord>

// Kept in module memory (never sessionStorage) so duplicated tabs get a distinct tabId.
const TAB_ID = randomId('tab')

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
    if (e.key === PRESENCE_KEY || e.key === null) notify()
  })
}

export function subscribePresence(fn: () => void) {
  bindStorage()
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export const presenceRevision = () => revision

function readMap(): PresenceMap {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(PRESENCE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as PresenceMap
  } catch {
    return {}
  }
}

function writeMap(map: PresenceMap) {
  if (typeof localStorage === 'undefined') return
  try {
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(PRESENCE_KEY)
    } else {
      localStorage.setItem(PRESENCE_KEY, JSON.stringify(map))
    }
  } catch {
    /* ignore storage quota / private mode errors */
  }
  notify()
}

function pruneExpired(map: PresenceMap, now: number): PresenceMap {
  const next: PresenceMap = {}
  for (const [id, rec] of Object.entries(map)) {
    if (
      rec &&
      typeof rec.accountId === 'number' &&
      typeof rec.sessionId === 'string' &&
      typeof rec.lastSeenAt === 'number' &&
      now - rec.lastSeenAt <= PRESENCE_TTL_MS
    ) {
      next[id] = rec
    }
  }
  return next
}

export function recordTabPresence(accountId: number, sessionId: string, now = Date.now()) {
  const next = pruneExpired(readMap(), now)
  next[TAB_ID] = { accountId, sessionId, lastSeenAt: now }
  writeMap(next)
}

export function removeTabPresence() {
  const map = readMap()
  if (!(TAB_ID in map)) return
  delete map[TAB_ID]
  writeMap(map)
}

export function removeSessionPresence(sessionId: string) {
  const map = readMap()
  let changed = false
  for (const [id, rec] of Object.entries(map)) {
    if (id === TAB_ID || rec?.sessionId === sessionId) {
      delete map[id]
      changed = true
    }
  }
  if (changed) writeMap(map)
}

export function activePresenceRecords(now = Date.now()): PresenceRecord[] {
  return Object.values(pruneExpired(readMap(), now))
}

