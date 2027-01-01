/*
 * DEMO ENVIRONMENT ONLY — shared synthetic data layer for the Lumiere authentication prototype.
 *
 * Everything here (accounts, mock credentials, sessions, invitations, recovery state, audit events)
 * is synthetic demonstration data kept in browser storage. Browser storage is NOT secure credential
 * storage and this module is NOT production authentication. A real backend must own all of this.
 */

import { passwordPolicy } from './passwordPolicy'
import { prototypeStorageLimits } from './prototypeStorageLimits'
import { removeSampleUsers } from './removeSampleUsers'
import type { SummarySnapshot } from '../dashboard/summarySnapshots'
import {
  LUMIERE_LOCK_AUTH,
  withOperationsAndAuthLocks,
  withStorageLock,
  type StorageLockContext,
} from '../operations/storage-coordination'
import { verifiedStorageSetItem } from '../operations/storage-errors'

export const STORE_VERSION = 1
export const CURRENT_DEMO_ACCOUNTS_MIGRATION = 5
const STORAGE_KEY = 'lumiere.demo.store'

/* ---------- Roles ---------- */

export const ROLES = ['System Admin', 'Executive', 'Event Manager', 'Warehouse Operations Manager', 'Ground Crew'] as const
export type Role = (typeof ROLES)[number]
export const isRole = (value: string): value is Role => (ROLES as readonly string[]).includes(value)

/* ---------- Policy (read-only prototype defaults) ---------- */

const MIN = 60_000
export const securityPolicy = {
  passwordMinLength: passwordPolicy.minLength,
  passwordMaxLength: passwordPolicy.maxLength,
  loginAttemptLimit: 5,
  lockDurationMs: 15 * MIN,
  inviteTtlMs: 24 * 60 * MIN,
  inviteResendCooldownMs: 30_000,
  otpTtlMs: 5 * MIN,
  otpMaxAttempts: 5,
  otpResendCooldownMs: MIN,
  otpMaxResends: 3,
  recoveryRequestWindowMs: 10 * MIN,
  recoveryRequestLimit: 5,
  recoveryAuthTtlMs: 10 * MIN,
  sessionIdleTimeoutMs: 30 * MIN,
} as const

/* ---------- Data structures ---------- */

/** Account lifecycle only. Invitation expiry and temporary locks are separate conditions. */
export type LifecycleStatus = 'Pending Activation' | 'Active' | 'Inactive'

export interface Account {
  id: number
  firstName: string
  lastName: string
  /** Stored normalized (trimmed, lowercase). */
  email: string
  /** Retained independently of the bounded audit log for legacy ownership checks. */
  previousEmails?: string[]
  /** Assigned at creation; never changed afterwards. */
  role: Role
  status: LifecycleStatus
  deletedAt?: number
  createdAt: number
  lastLoginAt: number | null
  /** Set once the initial activation completes; null means the account never activated. */
  activatedAt: number | null
  /** Seeded demo accounts display a fixed name. */
  displayName?: string
}

/** Synthetic mock credential. The digest is a non-cryptographic demo checksum, not real hashing. */
export interface Credential {
  accountId: number
  digest: string
  salt: string
  /** True while a seeded account still uses its demo123 exception. */
  seededDefault: boolean
  updatedAt: number
}

export interface LoginLock {
  accountId: number
  consecutiveFailures: number
  lockedUntil: number | null
  lockedAt: number | null
}

export type SessionEndReason = 'logout' | 'expired' | 'ended_by_admin' | 'deactivated' | 'password_reset' | 'password_changed' | 'demo_reset'

export interface Session {
  id: string
  accountId: number
  role: Role
  /** Browser label derived from the user agent, or "Unknown". Never IP or location data. */
  device: string
  startedAt: number
  lastActivityAt: number
  persistence: 'session' | 'local'
  status: 'active' | 'ended'
  endedAt: number | null
  endReason: SessionEndReason | null
}

export type AttemptResult = 'Success' | 'Failed' | 'Blocked'

export interface LoginAttempt {
  id: string
  correlationId?: string
  at: number
  email: string
  accountId: number | null
  role: Role | null
  result: AttemptResult
  reason?: string
}

export interface Invitation {
  token: string
  accountId: number
  email: string
  issuedAt: number
  expiresAt: number
  usedAt: number | null
  revokedAt: number | null
}

export interface RecoveryChallengeRecord {
  id: string
  identifier: string
  accountId: number | null
  /** Null for unknown/ineligible identifiers, so the challenge can never verify. */
  code: string | null
  issuedAt: number
  expiresAt: number
  resendAvailableAt: number
  attempts: number
  resends: number
  windowStart: number
  initiatedBy: 'self' | 'admin'
}

export interface RecoveryAuthorizationRecord {
  token: string
  accountId: number
  expiresAt: number
  usedAt: number | null
}

export type ActorRole = Role | 'Unauthenticated' | 'System'

export type AuditAction =
  | 'Login succeeded'
  | 'Login failed'
  | 'Login blocked'
  | 'Logout'
  | 'Session expired'
  | 'Session ended by admin'
  | 'Account created'
  | 'Invitation resent'
  | 'Invitation replaced'
  | 'Account activated'
  | 'Account edited'
  | 'Account deactivated'
  | 'Account deleted'
  | 'Account restored'
  | 'Account reactivated'
  | 'Password reset requested'
  | 'OTP verified'
  | 'OTP verification failed'
  | 'Password reset completed'
  | 'Password changed'
  | 'Account locked'
  | 'Account unlocked'
  | 'Pitch created'
  | 'Pitch updated'
  | 'Pitch approved'
  | 'Pitch deleted'
  | 'Mood board created'
  | 'Mood board updated'
  | 'Mood board deleted'
  | 'Approval published'
  | 'Stock allocated'
  | 'Inventory stock adjusted'
  | 'Dispatch batch created'
  | 'Dispatch batch updated'
  | 'Dispatch batch stage updated'
  | 'Dispatch batch deleted'
  | 'Loading checklist submitted'
  | 'Venue arrival confirmed'
  | 'Warehouse arrival confirmed'
  | 'Return count submitted'
  | 'Return checklist submitted'
  | 'Warehouse accountability closed'
  | 'Vendor created'
  | 'Vendor updated'
  | 'Vendor deleted'
  | 'Acquisition created'
  | 'Acquisition received'
  | 'Production job updated'
  | 'Incident reported'

export const AUDIT_ACTIONS: AuditAction[] = [
  'Login succeeded', 'Login failed', 'Login blocked', 'Logout', 'Session expired', 'Session ended by admin',
  'Account created', 'Invitation resent', 'Invitation replaced', 'Account activated', 'Account edited', 'Account deactivated', 'Account deleted', 'Account restored', 'Account reactivated',
  'Account locked', 'Account unlocked', 'Password reset requested', 'OTP verified', 'OTP verification failed', 'Password reset completed', 'Password changed',
  'Pitch created', 'Pitch updated', 'Pitch approved', 'Pitch deleted',
  'Mood board created', 'Mood board updated', 'Mood board deleted',
  'Approval published', 'Stock allocated', 'Inventory stock adjusted',
  'Dispatch batch created', 'Dispatch batch updated', 'Dispatch batch stage updated', 'Dispatch batch deleted',
  'Loading checklist submitted', 'Venue arrival confirmed', 'Warehouse arrival confirmed', 'Return count submitted', 'Return checklist submitted', 'Warehouse accountability closed',
  'Vendor created', 'Vendor updated', 'Vendor deleted',
  'Acquisition created', 'Acquisition received',
  'Production job updated', 'Incident reported',
]

export interface AuditChange {
  field: string
  from: string
  to: string
}

export type AuditTargetType =
  | 'account'
  | 'session'
  | 'system'
  | 'pitch'
  | 'mood-board'
  | 'order'
  | 'inventory'
  | 'acquisition'
  | 'vendor'
  | 'production'
  | 'dispatch'
  | 'rental'
  | 'incident'

export interface AuditEvent {
  id: string
  operationId?: string
  correlationId?: string
  at: number
  actor: { accountId: number | null; name: string; email: string | null; firstName?: string; lastName?: string }
  /** Role at the time of the event. */
  actorRole: ActorRole
  action: AuditAction
  target: { type: AuditTargetType; id: string; label: string }
  result: AttemptResult
  description: string
  changes?: AuditChange[]
}

export interface DemoState {
  version: number
  demoAccountsMigrationVersion?: number
  summaryDemoSeededAt?: number
  additionalDemoUsersSeededAt?: number
  roleRankingDemoSeededAt?: number
  activityHistoryDemoSeededAt?: number
  summaryHistory?: readonly SummarySnapshot[]
  nextAccountId: number
  accounts: Account[]
  credentials: Credential[]
  locks: LoginLock[]
  sessions: Session[]
  loginAttempts: LoginAttempt[]
  invitations: Invitation[]
  inviteCooldowns: Record<number, number>
  challenges: RecoveryChallengeRecord[]
  recoveryRequests: Record<string, number[]>
  recoveryAuthorizations: RecoveryAuthorizationRecord[]
  audit: AuditEvent[]
  latest: { invitation: string | null; challenge: string | null; recovery: string | null }
  failNextRequest: boolean
}

/* ---------- Helpers ---------- */

export const normalizeEmail = (email: string) => email.trim().toLowerCase()
export const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const randomToken = () => crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '')
export const randomId = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 12)}`
export const randomOtp = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0')

// Demo-only checksum (FNV-1a). Deliberately simple: this is synthetic data, not credential security.
function demoDigest(password: string, salt: string) {
  let h = 0x811c9dc5
  const input = `${salt}:${password}`
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** Short non-reversible reference for a session, safe to store in audit records. Never the session identifier itself. */
export const sessionRef = (sessionId: string) => `session-${demoDigest(sessionId, 'audit-ref')}`

export const accountName = (a: Pick<Account, 'firstName' | 'lastName' | 'displayName'>) => a.displayName ?? `${a.firstName} ${a.lastName}`.trim()

export function browserLabel(): string {
  if (typeof navigator === 'undefined') return 'Unknown'
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : null
  return browser ? `${browser}${os ? ` on ${os}` : ''}` : 'Unknown'
}

/* ---------- Seed ---------- */

export const DEMO_PASSWORD = 'demo123'
// Keeps store IDs distinct from the legacy sample rows in src/data.ts.
const ACCOUNT_ID_BASE = 100_000

const SEED: { email: string; role: Role; displayName: string; firstName: string; lastName: string }[] = [
  { email: 'admin@demo.com', role: 'System Admin', displayName: 'System Admin', firstName: 'System', lastName: 'Admin' },
  { email: 'executive@demo.com', role: 'Executive', displayName: 'Executive', firstName: 'Executive', lastName: '' },
  { email: 'eventmanager@demo.com', role: 'Event Manager', displayName: 'Event Manager', firstName: 'Event', lastName: 'Manager' },
  { email: 'warehouseops@demo.com', role: 'Warehouse Operations Manager', displayName: 'Warehouse Operations Manager', firstName: 'Warehouse Operations', lastName: 'Manager' },
  { email: 'crew@demo.com', role: 'Ground Crew', displayName: 'Ground Crew', firstName: 'Ground', lastName: 'Crew' },
  { email: 'crew1@demo.com', role: 'Ground Crew', displayName: 'Ground Crew 1', firstName: 'Ground', lastName: 'Crew 1' },
  { email: 'crew2@demo.com', role: 'Ground Crew', displayName: 'Ground Crew 2', firstName: 'Ground', lastName: 'Crew 2' },
  { email: 'crew3@demo.com', role: 'Ground Crew', displayName: 'Ground Crew 3', firstName: 'Ground', lastName: 'Crew 3' },
  { email: 'crew4@demo.com', role: 'Ground Crew', displayName: 'Ground Crew 4', firstName: 'Ground', lastName: 'Crew 4' },
  { email: 'crew5@demo.com', role: 'Ground Crew', displayName: 'Ground Crew 5', firstName: 'Ground', lastName: 'Crew 5' },
  { email: 'crew6@demo.com', role: 'Ground Crew', displayName: 'Ground Crew 6', firstName: 'Ground', lastName: 'Crew 6' },
  { email: 'crew7@demo.com', role: 'Ground Crew', displayName: 'Ground Crew 7', firstName: 'Ground', lastName: 'Crew 7' },
]

const GMT8_OFFSET = 8 * 60 * 60_000

function manilaTime(year: number, month: number, day: number, hour = 9, minute = 0) {
  return Date.UTC(year, month, day, hour, minute) - GMT8_OFFSET
}

function recentCompletedManilaMonths(now: number) {
  const d = new Date(now + GMT8_OFFSET)
  const curYear = d.getUTCFullYear()
  const curMonth = d.getUTCMonth()
  const prev1 = curMonth === 0 ? { year: curYear - 1, month: 11 } : { year: curYear, month: curMonth - 1 }
  const prev2 = prev1.month === 0 ? { year: prev1.year - 1, month: 11 } : { year: prev1.year, month: prev1.month - 1 }
  const curMonthStart = Date.UTC(curYear, curMonth, 1) - GMT8_OFFSET
  const prev1Start = Date.UTC(prev1.year, prev1.month, 1) - GMT8_OFFSET
  const prev2Start = Date.UTC(prev2.year, prev2.month, 1) - GMT8_OFFSET
  return { prev1, prev2, prev1Start, prev1End: curMonthStart - 1, prev2Start, prev2End: prev1Start - 1 }
}

function seedAccountTimestamps(now: number): number[] {
  const { prev1, prev2 } = recentCompletedManilaMonths(now)
  return [
    manilaTime(prev2.year, prev2.month, 2, 9, 0),
    manilaTime(prev2.year, prev2.month, 5, 10, 0),
    manilaTime(prev2.year, prev2.month, 8, 10, 30),
    manilaTime(prev2.year, prev2.month, 11, 11, 0),
    manilaTime(prev2.year, prev2.month, 14, 9, 30),
    manilaTime(prev2.year, prev2.month, 17, 13, 0),
    manilaTime(prev2.year, prev2.month, 20, 14, 0),
    manilaTime(prev2.year, prev2.month, 24, 15, 0),
    manilaTime(prev1.year, prev1.month, 3, 9, 30),
    manilaTime(prev1.year, prev1.month, 7, 10, 15),
    manilaTime(prev1.year, prev1.month, 12, 11, 45),
    manilaTime(prev1.year, prev1.month, 18, 14, 20),
  ]
}

function buildSeedLoginAttempts(accounts: readonly Account[], now: number): LoginAttempt[] {
  const { prev1, prev2 } = recentCompletedManilaMonths(now)
  const byEmail = new Map(accounts.map((a) => [a.email.trim().toLowerCase(), a]))
  const specs: { email: string; tag: string; at: number }[] = [
    // Earlier completed month (8 unique users: SEED[0..7])
    { email: 'admin@demo.com', tag: 'p2', at: manilaTime(prev2.year, prev2.month, 10, 9, 15) },
    { email: 'executive@demo.com', tag: 'p2', at: manilaTime(prev2.year, prev2.month, 12, 10, 5) },
    { email: 'eventmanager@demo.com', tag: 'p2', at: manilaTime(prev2.year, prev2.month, 15, 11, 0) },
    { email: 'warehouseops@demo.com', tag: 'p2', at: manilaTime(prev2.year, prev2.month, 16, 13, 30) },
    { email: 'crew@demo.com', tag: 'p2', at: manilaTime(prev2.year, prev2.month, 19, 8, 45) },
    { email: 'crew1@demo.com', tag: 'p2', at: manilaTime(prev2.year, prev2.month, 21, 14, 10) },
    { email: 'crew2@demo.com', tag: 'p2', at: manilaTime(prev2.year, prev2.month, 23, 15, 20) },
    { email: 'crew3@demo.com', tag: 'p2', at: manilaTime(prev2.year, prev2.month, 26, 16, 0) },
    // Latest completed month (6 returning from earlier cohort + 2 newly created users)
    { email: 'admin@demo.com', tag: 'p1', at: manilaTime(prev1.year, prev1.month, 6, 9, 20) },
    { email: 'executive@demo.com', tag: 'p1', at: manilaTime(prev1.year, prev1.month, 9, 10, 10) },
    { email: 'eventmanager@demo.com', tag: 'p1', at: manilaTime(prev1.year, prev1.month, 11, 11, 5) },
    { email: 'warehouseops@demo.com', tag: 'p1', at: manilaTime(prev1.year, prev1.month, 14, 13, 15) },
    { email: 'crew@demo.com', tag: 'p1', at: manilaTime(prev1.year, prev1.month, 16, 8, 50) },
    { email: 'crew1@demo.com', tag: 'p1', at: manilaTime(prev1.year, prev1.month, 20, 14, 0) },
    { email: 'crew4@demo.com', tag: 'p1', at: manilaTime(prev1.year, prev1.month, 15, 9, 45) },
    { email: 'crew5@demo.com', tag: 'p1', at: manilaTime(prev1.year, prev1.month, 22, 10, 30) },
  ]
  const attempts: LoginAttempt[] = []
  for (const spec of specs) {
    const acct = byEmail.get(spec.email)
    if (!acct) continue
    const at = Math.max(spec.at, acct.createdAt)
    attempts.push({
      id: `seed_att_${acct.id}_${spec.tag}`,
      at,
      email: acct.email,
      accountId: acct.id,
      role: acct.role,
      result: 'Success',
    })
  }
  return attempts.sort((a, b) => b.at - a.at)
}

function seedState(): DemoState {
  const now = Date.now()
  const seedTimes = seedAccountTimestamps(now)
  const accounts: Account[] = SEED.map((s, i) => {
    const createdAt = seedTimes[i] ?? now
    return { id: ACCOUNT_ID_BASE + i + 1, ...s, status: 'Active', createdAt, lastLoginAt: null, activatedAt: createdAt }
  })
  const loginAttempts = buildSeedLoginAttempts(accounts, now)
  for (const att of loginAttempts) {
    const acct = accounts.find((a) => a.id === att.accountId)
    if (acct && (acct.lastLoginAt === null || att.at > acct.lastLoginAt)) {
      acct.lastLoginAt = att.at
    }
  }
  const credentials: Credential[] = accounts.map((a) => {
    const salt = randomToken().slice(0, 16)
    return { accountId: a.id, salt, digest: demoDigest(DEMO_PASSWORD, salt), seededDefault: true, updatedAt: a.createdAt }
  })
  return {
    version: STORE_VERSION,
    demoAccountsMigrationVersion: CURRENT_DEMO_ACCOUNTS_MIGRATION,
    nextAccountId: ACCOUNT_ID_BASE + accounts.length + 1,
    accounts,
    credentials,
    locks: [],
    sessions: [],
    loginAttempts,
    invitations: [],
    inviteCooldowns: {},
    challenges: [],
    recoveryRequests: {},
    recoveryAuthorizations: [],
    audit: [],
    latest: { invitation: null, challenge: null, recovery: null },
    failNextRequest: false,
  }
}

/* ---------- Persistence and cross-tab sync ---------- */

// Migrate legacy contact fields without resetting accounts, sessions, or email recovery.
function emailOnlyState(value: DemoState): DemoState {
  return JSON.parse(JSON.stringify(value), (key, item) => {
    if (/^(phone|phoneNumber|telephone|mobileNumber)$/i.test(key)) return undefined
    if (Array.isArray(item)) return item.filter((entry) => !entry || typeof entry !== 'object' || !/^phone( number)?$/i.test(entry.field ?? ''))
    return item
  }) as DemoState
}

function migrateDemoState(parsed: DemoState): DemoState {
  const cleaned = removeSampleUsers(emailOnlyState(parsed))
  const migrationVersion = cleaned.demoAccountsMigrationVersion ?? 0

  if (migrationVersion < 4) {
    const now = Date.now()
    const seedTimes = seedAccountTimestamps(now)
    const { prev1End, prev2Start } = recentCompletedManilaMonths(now)
    const usedIds = new Set(cleaned.accounts.map((a) => a.id))
    let nextId = Math.max(cleaned.nextAccountId || 1, ACCOUNT_ID_BASE + SEED.length + 1, ...cleaned.accounts.map((a) => a.id + 1))

    SEED.forEach((seed, index) => {
      const seedCreatedAt = seedTimes[index] ?? now
      const existing = cleaned.accounts.find((a) => a.email.trim().toLowerCase() === seed.email)
      if (existing) {
        existing.role = seed.role
        existing.status = 'Active'
        existing.deletedAt = undefined
        if (existing.createdAt > prev1End) {
          existing.createdAt = seedCreatedAt
          existing.activatedAt = seedCreatedAt
        } else {
          existing.activatedAt = existing.activatedAt ?? existing.createdAt
        }
        existing.displayName = existing.displayName ?? seed.displayName
        setPassword(cleaned, existing.id, DEMO_PASSWORD, true)
      } else {
        const preferredId = ACCOUNT_ID_BASE + index + 1
        const allocatedId = !usedIds.has(preferredId) ? preferredId : nextId++
        usedIds.add(allocatedId)
        if (allocatedId >= nextId) nextId = allocatedId + 1
        const account: Account = {
          id: allocatedId,
          ...seed,
          status: 'Active',
          createdAt: seedCreatedAt,
          lastLoginAt: null,
          activatedAt: seedCreatedAt,
        }
        cleaned.accounts.push(account)
        setPassword(cleaned, account.id, DEMO_PASSWORD, true)
      }
    })

    const hasHistoricalDemoAttempts = cleaned.loginAttempts.some(
      (att) => att.result === 'Success' && att.at >= prev2Start && att.at <= prev1End,
    )
    if (!hasHistoricalDemoAttempts) {
      const existingIds = new Set(cleaned.loginAttempts.map((a) => a.id))
      const seededAttempts = buildSeedLoginAttempts(cleaned.accounts, now).filter((a) => !existingIds.has(a.id))
      cleaned.loginAttempts = [...cleaned.loginAttempts, ...seededAttempts]
        .sort((a, b) => b.at - a.at)
        .slice(0, prototypeStorageLimits.loginAttempts)
      for (const att of seededAttempts) {
        const acct = cleaned.accounts.find((a) => a.id === att.accountId)
        if (acct && (acct.lastLoginAt === null || att.at > acct.lastLoginAt)) {
          acct.lastLoginAt = att.at
        }
      }
    }

    cleaned.nextAccountId = Math.max(nextId, ...cleaned.accounts.map((a) => a.id + 1))
    cleaned.demoAccountsMigrationVersion = 4
  } else {
    cleaned.nextAccountId = Math.max(cleaned.nextAccountId || 1, ...cleaned.accounts.map((a) => a.id + 1))
  }

  if ((cleaned.demoAccountsMigrationVersion ?? 0) < CURRENT_DEMO_ACCOUNTS_MIGRATION) {
    SEED.forEach((seed, index) => {
      const builtInId = ACCOUNT_ID_BASE + index + 1
      const existing = cleaned.accounts.find(
        (a) => a.id === builtInId || a.email.trim().toLowerCase() === seed.email,
      )
      if (!existing) return
      const oldDisplayName = `Demo ${seed.displayName}`
      const currentDisplayName = existing.displayName?.trim()
      if (
        existing.firstName === 'Demo' &&
        existing.lastName === seed.displayName &&
        (currentDisplayName === undefined || currentDisplayName === oldDisplayName)
      ) {
        existing.firstName = seed.firstName
        existing.lastName = seed.lastName
        existing.displayName = seed.displayName
      } else if (
        currentDisplayName === oldDisplayName &&
        existing.firstName === seed.firstName &&
        existing.lastName === seed.lastName
      ) {
        existing.displayName = seed.displayName
      }
    })
    cleaned.demoAccountsMigrationVersion = CURRENT_DEMO_ACCOUNTS_MIGRATION
  }
  // Keep historical owners even after the rolling audit log drops old edits.
  for (const event of cleaned.audit ?? []) {
    if (event.action !== 'Account edited' || event.target.type !== 'account') continue
    const account = cleaned.accounts.find(a => a.id === Number(event.target.id))
    if (!account) continue
    for (const change of event.changes ?? []) {
      if (change.field !== 'Email' || !change.from) continue
      const previous = normalizeEmail(change.from)
      if (emailPattern.test(previous) && !account.previousEmails?.includes(previous)) {
        account.previousEmails = [...(account.previousEmails ?? []), previous]
      }
    }
  }
  return cleaned
}

let lastAuthRaw: string | null = null
let authStorageCorrupted = false
let authStorageInaccessible = false

function load(): DemoState {
  let raw: string | null = null
  let readOk = false
  try {
    raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null
    readOk = true
    authStorageInaccessible = false
    if (raw) {
      const parsed = JSON.parse(raw) as DemoState
      // Versioned initialization: keep existing demo changes; only reseed on a schema change.
      if (parsed?.version === STORE_VERSION) {
        authStorageCorrupted = false
        const migrated = migrateDemoState(parsed)
        const migratedRaw = JSON.stringify(migrated)
        if (migratedRaw !== raw) save(migrated)
        else lastAuthRaw = raw
        return migrated
      }
      authStorageCorrupted = true
      return seedState()
    }
  } catch {
    if (raw !== null) {
      authStorageCorrupted = true
    } else if (!readOk) {
      authStorageInaccessible = true
    }
    // Preserve corrupted or inaccessible storage untouched; never overwrite with seed data.
    return seedState()
  }
  authStorageCorrupted = false
  const fresh = seedState()
  if (raw === null && readOk) {
    save(fresh)
  }
  return fresh
}

function save(s: DemoState) {
  if (authStorageCorrupted || authStorageInaccessible) return
  try {
    const serialized = JSON.stringify(s)
    localStorage.setItem(STORAGE_KEY, serialized)
    lastAuthRaw = serialized
  } catch {
    /* storage may be unavailable (private mode); state stays in memory */
  }
}

let state: DemoState = load()
let revision = 0
const listeners = new Set<() => void>()
const notify = () => {
  revision++
  listeners.forEach((l) => l())
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY) return
    if (e.newValue === null) {
      state = load()
    } else {
      try {
        const next = JSON.parse(e.newValue) as DemoState
        if (next?.version === STORE_VERSION) {
          state = migrateDemoState(next)
          if (JSON.stringify(state) !== e.newValue) save(state)
        }
      } catch {
        return
      }
    }
    notify()
  })
}

export const getState = (): Readonly<DemoState> => state

export function readAuthoritativeAuthState():
  | { ok: true; state: Readonly<DemoState> }
  | { ok: false; error: string } {
  if (typeof localStorage !== 'undefined') {
    let raw: string | null = null
    let readOk = false
    try {
      raw = localStorage.getItem(STORAGE_KEY)
      readOk = true
      authStorageInaccessible = false
      if (raw !== null) {
        const parsed = JSON.parse(raw) as DemoState
        if (parsed?.version !== STORE_VERSION) {
          authStorageCorrupted = true
          return { ok: false, error: 'Authentication storage is corrupted or unsupported.' }
        }
        authStorageCorrupted = false
        if (raw !== lastAuthRaw) {
          state = migrateDemoState(parsed)
          lastAuthRaw = raw
        }
      } else {
        authStorageCorrupted = false
      }
    } catch {
      if (raw !== null) {
        authStorageCorrupted = true
        return { ok: false, error: 'Authentication storage is corrupted.' }
      }
      if (!readOk) {
        authStorageInaccessible = true
        return { ok: false, error: 'Authentication storage is unavailable.' }
      }
    }
  }
  if (authStorageCorrupted || authStorageInaccessible) {
    return {
      ok: false,
      error: authStorageCorrupted
        ? 'Authentication storage is corrupted.'
        : 'Authentication storage is unavailable.',
    }
  }
  return { ok: true, state }
}
export const storeRevision = () => revision
export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The only write path: mutate a draft, then persist and notify (this tab + other tabs via storage). */
export function update<T>(mutator: (draft: DemoState) => T, requirePersistence = false): T {
  let base = state
  if (typeof localStorage !== 'undefined') {
    let latestRaw: string | null = null
    let readOk = false
    try {
      latestRaw = localStorage.getItem(STORAGE_KEY)
      readOk = true
      authStorageInaccessible = false
      if (latestRaw) {
        const latestParsed = JSON.parse(latestRaw) as DemoState
        if (latestParsed?.version === STORE_VERSION) {
          authStorageCorrupted = false
          if (requirePersistence || latestRaw !== lastAuthRaw) {
            base = migrateDemoState(latestParsed)
            lastAuthRaw = latestRaw
          }
        } else {
          authStorageCorrupted = true
        }
      }
    } catch {
      if (latestRaw !== null) {
        authStorageCorrupted = true
      } else if (!readOk) {
        authStorageInaccessible = true
      }
    }
  }
  if (authStorageCorrupted) {
    throw new Error('Authentication storage is corrupted and cannot be overwritten.')
  }
  if (authStorageInaccessible && requirePersistence) {
    throw new Error('Browser storage is unavailable.')
  }
  const draft = requirePersistence || base !== state ? structuredClone(base) : state
  const result = mutator(draft)
  // Identity edits must survive a reload before other records can rely on them.
  if (requirePersistence) {
    if (typeof localStorage === 'undefined') {
      throw new Error('Browser storage is unavailable.')
    }
    const serialized = JSON.stringify(draft)
    verifiedStorageSetItem(localStorage, STORAGE_KEY, serialized)
    lastAuthRaw = serialized
  } else {
    save(draft)
  }
  state = { ...draft }
  notify()
  return result
}

export async function updateCoordinated<T>(
  mutator: (draft: DemoState) => T,
  requirePersistence = false,
  context?: StorageLockContext,
): Promise<T> {
  return withStorageLock(
    LUMIERE_LOCK_AUTH,
    () => update(mutator, requirePersistence),
    context,
  )
}

export const DEMO_STATE_RESET_EVENT = 'lumiere:demo-state-reset'

function clearDemoFeatureStorage() {
  if (typeof localStorage !== 'undefined') {
    const keysToRemove: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (!k) continue
      if (
        k === 'lumiere.demo.presence' ||
        k === 'lumiere.demo.engagement' ||
        k === 'lumiere.operations.store.v51' ||
        k.startsWith('lumiere-event-manager-preview-v1:') ||
        k.startsWith('lumiere.ground-crew.') ||
        k.startsWith('lumiere-moodboard-')
      ) {
        keysToRemove.push(k)
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k)
    }
  }
  if (typeof sessionStorage !== 'undefined') {
    const sessionKeys: string[] = []
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i)
      if (!k) continue
      if (
        k === 'lumiere.warehouse.selectedEventId' ||
        k.startsWith('lumiere-approval-handoff-v1:')
      ) {
        sessionKeys.push(k)
      }
    }
    for (const k of sessionKeys) {
      sessionStorage.removeItem(k)
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DEMO_STATE_RESET_EVENT))
  }
}

export function resetDemoState() {
  authStorageCorrupted = false
  clearDemoFeatureStorage()
  state = seedState()
  save(state)
  notify()
}

export async function resetDemoStateCoordinated(): Promise<void> {
  return withOperationsAndAuthLocks(() => {
    resetDemoState()
  })
}

/* ---------- Queries ---------- */

export const findAccount = (id: number) => state.accounts.find((a) => a.id === id)
export const findAccountByEmail = (email: string) => {
  const e = normalizeEmail(email)
  return state.accounts.find((a) => a.email === e)
}
export const emailInUse = (email: string, exceptId?: number) => {
  const a = findAccountByEmail(email)
  return !!a && a.id !== exceptId
}

export const currentInvitation = (accountId: number) =>
  [...state.invitations].reverse().find((i) => i.accountId === accountId && !i.revokedAt && !i.usedAt)

export type InvitationCondition = 'Valid invitation' | 'Expired Invitation' | null
export function invitationCondition(accountId: number, now = Date.now()): InvitationCondition {
  const a = findAccount(accountId)
  if (!a || a.status !== 'Pending Activation') return null
  const inv = currentInvitation(accountId)
  return inv && now <= inv.expiresAt ? 'Valid invitation' : 'Expired Invitation'
}

export function lockInfo(accountId: number, now = Date.now()) {
  const l = state.locks.find((x) => x.accountId === accountId)
  const locked = !!l?.lockedUntil && now < l.lockedUntil
  return { locked, lockedUntil: locked ? l!.lockedUntil : null, consecutiveFailures: l?.consecutiveFailures ?? 0 }
}

export const activeSessions = (accountId?: number) =>
  state.sessions.filter((s) => s.status === 'active' && (accountId === undefined || s.accountId === accountId))

/* ---------- Mock credentials ---------- */

/** Passwords are only ever compared here and never returned, logged, or displayed. */
export function verifyPassword(accountId: number, password: string) {
  const c = state.credentials.find((x) => x.accountId === accountId)
  return !!c && c.digest === demoDigest(password, c.salt)
}

/** Replaces the account's mock credential. Callers must validate the shared password policy first. */
export function setPassword(draft: DemoState, accountId: number, password: string, seededDefault = false) {
  const salt = randomToken().slice(0, 16)
  const next: Credential = { accountId, salt, digest: demoDigest(password, salt), seededDefault, updatedAt: Date.now() }
  draft.credentials = [...draft.credentials.filter((c) => c.accountId !== accountId), next]
}

/* ---------- Session primitives ---------- */

export function endSessions(draft: DemoState, predicate: (s: Session) => boolean, reason: SessionEndReason) {
  const now = Date.now()
  const ended: Session[] = []
  draft.sessions = draft.sessions.map((s) => {
    if (s.status !== 'active' || !predicate(s)) return s
    const e = { ...s, status: 'ended' as const, endedAt: now, endReason: reason }
    ended.push(e)
    return e
  })
  return ended
}

export function recordLoginAttempt(draft: DemoState, attempt: Omit<LoginAttempt, 'id' | 'at'>) {
  const correlationId = attempt.correlationId ?? randomId('op')
  const existing = draft.loginAttempts.find((entry) => entry.correlationId === correlationId)
  if (existing) return existing
  const entry = { id: randomId('att'), at: Date.now(), ...attempt, correlationId }
  draft.loginAttempts = [entry, ...draft.loginAttempts].slice(0, prototypeStorageLimits.loginAttempts)
  return entry
}

/* ---------- Audit ---------- */

const SECRET_FIELD = /password|token|otp|code|secret|digest|salt|credential/i
const SECRET_VALUE = /\b[a-f0-9]{32,}\b/gi
const scrub = (v: string) => v.replace(SECRET_VALUE, '[redacted]')

export type AuditActor = { account: Account | null; role?: ActorRole }
export const SYSTEM_ACTOR: AuditActor = { account: null, role: 'System' }
export const UNAUTHENTICATED_ACTOR: AuditActor = { account: null, role: 'Unauthenticated' }

let auditOperation: string | undefined

/** Scope a synchronous operation after async work completes; never span an await. */
export function runAuditOperation<T>(operationId: string, operation: () => T): T {
  const previous = auditOperation
  auditOperation = operationId
  try { return operation() } finally { auditOperation = previous }
}

/**
 * Single shared activity recorder. Strips secret-bearing fields, redacts token-shaped values,
 * and deduplicates only the same action/target within an explicitly identified operation.
 * Independent calls get independent IDs, even when their timestamps and descriptions match.
 */
export function recordAudit(
  draft: DemoState,
  input: { actor: AuditActor; action: AuditAction; target: AuditEvent['target']; result?: AttemptResult; description: string; changes?: AuditChange[]; operationId?: string; correlationId?: string },
): AuditEvent | null {
  const now = Date.now()
  const a = input.actor.account
  const operationId = input.operationId ?? auditOperation ?? randomId('op')
  const existing = draft.audit.find((event) => event.operationId === operationId && event.action === input.action && event.target.type === input.target.type && event.target.id === input.target.id)
  if (existing) return existing
  const fallbackName = (input.actor as { name?: string }).name?.trim()
  const fallbackEmail = (input.actor as { email?: string | null }).email ?? null
  const event: AuditEvent = {
    id: randomId('evt'),
    operationId,
    correlationId: input.correlationId ?? operationId,
    at: now,
    actor: a
      ? { accountId: a.id, name: accountName(a), email: a.email, firstName: a.firstName, lastName: a.lastName }
      : { accountId: null, name: fallbackName || (input.actor.role ?? 'System'), email: fallbackEmail },
    actorRole: a ? (input.actor.role ?? a.role) : (input.actor.role ?? 'System'),
    action: input.action,
    target: { ...input.target, label: scrub(input.target.label) },
    result: input.result ?? 'Success',
    description: scrub(input.description),
    changes: input.changes?.filter((c) => !SECRET_FIELD.test(c.field)).map((c) => ({ field: c.field, from: scrub(c.from), to: scrub(c.to) })),
  }
  draft.audit = [event, ...draft.audit].slice(0, prototypeStorageLimits.auditEvents)
  return event
}

export const accountTarget = (a: Account): AuditEvent['target'] => ({ type: 'account', id: String(a.id), label: `${accountName(a)} (${a.email})` })
