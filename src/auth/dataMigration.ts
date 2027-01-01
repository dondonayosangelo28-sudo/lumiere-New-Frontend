import {
  buildAccountLookup,
  normalizeEmailAddress,
  resolveAccountByEmailUnambiguously,
  type AccountLookup,
} from './identity'
import { getState as getAuthState } from './store'
import { backfillOperationsAccountIds, linkDraftCrew } from '../operations/identity-helpers'
import { OPERATIONS_STORAGE_KEY } from '../operations/store-core'
import {
  withOperationsAndAuthLocks,
  type StorageLockContext,
} from '../operations/storage-coordination'
import type { OperationsStoreState } from '../operations/types'

export const IDENTITY_MIGRATION_STATUS_KEY = 'lumiere.identity.migration.v1'

export interface IdentityMigrationResult {
  version: 1
  completed: boolean
  migratedKeys: string[]
  skippedKeys: string[]
  unresolvedCount: number
  errors: string[]
  ranAt: string
}

function safeGet(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

function safeSet(storage: Storage, key: string, value: string): boolean {
  try {
    storage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

function migrateExactKey(
  storage: Storage,
  legacyKey: string,
  targetKey: string,
  result: IdentityMigrationResult,
  merge?: (legacyRaw: string, existingRaw: string) => string | null,
): void {
  const legacyRaw = safeGet(storage, legacyKey)
  if (legacyRaw === null) return
  const existingRaw = safeGet(storage, targetKey)
  if (existingRaw === null) {
    if (safeSet(storage, targetKey, legacyRaw)) {
      result.migratedKeys.push(targetKey)
    } else {
      result.errors.push(`Failed to write ${targetKey}`)
    }
    return
  }
  if (merge) {
    try {
      const merged = merge(legacyRaw, existingRaw)
      if (merged !== null && merged !== existingRaw) {
        if (safeSet(storage, targetKey, merged)) {
          result.migratedKeys.push(targetKey)
        } else {
          result.errors.push(`Failed to merge ${targetKey}`)
        }
        return
      }
    } catch {
      result.errors.push(`Malformed data while merging ${legacyKey}`)
      return
    }
  }
  result.skippedKeys.push(targetKey)
}

function migratePrefixedEmailKeys(
  storage: Storage,
  legacyPrefix: string,
  targetPrefix: string,
  lookup: AccountLookup,
  result: IdentityMigrationResult,
  options?: {
    validate?: (raw: string) => boolean
    transform?: (raw: string, accountId: number) => string
    merge?: (legacyRaw: string, existingRaw: string) => string | null
  },
): void {
  let keys: string[] = []
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i)
      if (k && k.startsWith(legacyPrefix) && !k.startsWith(targetPrefix)) keys.push(k)
    }
  } catch {
    result.errors.push(`Unable to enumerate keys for ${legacyPrefix}`)
    return
  }

  for (const legacyKey of keys) {
    const emailPart = normalizeEmailAddress(legacyKey.slice(legacyPrefix.length))
    if (!emailPart) {
      result.unresolvedCount += 1
      continue
    }
    const account = resolveAccountByEmailUnambiguously(emailPart, lookup)
    if (!account) {
      // Unresolved or ambiguous: preserve legacy key untouched, never guess ownership
      result.unresolvedCount += 1
      continue
    }
    const raw = safeGet(storage, legacyKey)
    if (raw === null) continue
    try {
      if (options?.validate && !options.validate(raw)) throw new Error('Invalid record')
    } catch {
      result.errors.push(`Invalid legacy payload at ${legacyKey}`)
      continue
    }
    const payload = options?.transform ? options.transform(raw, account.id) : raw
    const targetKey = `${targetPrefix}${account.id}`
    const existingRaw = safeGet(storage, targetKey)
    if (existingRaw === null) {
      if (safeSet(storage, targetKey, payload)) {
        result.migratedKeys.push(targetKey)
      } else {
        result.errors.push(`Failed to write ${targetKey}`)
      }
      continue
    }
    if (options?.merge) {
      try {
        const merged = options.merge(payload, existingRaw)
        if (merged !== null && merged !== existingRaw) {
          if (safeSet(storage, targetKey, merged)) {
            result.migratedKeys.push(targetKey)
          } else {
            result.errors.push(`Failed to merge ${targetKey}`)
          }
          continue
        }
      } catch {
        result.errors.push(`Failed to merge ${legacyKey} into ${targetKey}`)
        continue
      }
    }
    result.skippedKeys.push(targetKey)
  }
}

/**
 * Runs an idempotent, backward-compatible Phase 1 identity migration across
 * browser storage. Legacy keys are kept intact as recoverable backups and
 * unresolved/ambiguous records are never assigned to another account.
 */
export function runIdentityMigration(): IdentityMigrationResult {
  const result: IdentityMigrationResult = {
    version: 1,
    completed: false,
    migratedKeys: [],
    skippedKeys: [],
    unresolvedCount: 0,
    errors: [],
    ranAt: new Date().toISOString(),
  }

  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    result.completed = true
    return result
  }

  const storage = window.localStorage
  const auth = getAuthState()
  const lookup = buildAccountLookup(auth.accounts, auth.audit)

  // 1. User preferences: lumiere.app.preferences.<email> -> lumiere.app.preferences.v2:<id>
  migratePrefixedEmailKeys(
    storage,
    'lumiere.app.preferences.',
    'lumiere.app.preferences.v2:',
    lookup,
    result,
    {
      validate: (raw) => {
        if (raw.trim().startsWith('{')) {
          const parsed = JSON.parse(raw)
          return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        }
        return false
      },
    },
  )

  // 2. Event Manager preview projects & drafts
  migratePrefixedEmailKeys(
    storage,
    'lumiere-event-manager-preview-v1:',
    'lumiere-event-manager-preview-v2:',
    lookup,
    result,
    {
      validate: (raw) => {
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed)
      },
    },
  )

  // 3. Event Manager theme mood boards
  migratePrefixedEmailKeys(
    storage,
    'lumiere-event-manager-themes-v1:',
    'lumiere-event-manager-themes-v2:',
    lookup,
    result,
  )

  // 4. Event Manager calendar activities (backfill createdByAccountId)
  migratePrefixedEmailKeys(
    storage,
    'lumiere-event-manager-calendar-activities-v1:',
    'lumiere-event-manager-calendar-activities-v2:',
    lookup,
    result,
    {
      validate: (raw) => Array.isArray(JSON.parse(raw)),
      transform: (raw, accountId) => {
        const parsed = JSON.parse(raw) as Array<Record<string, unknown>>
        const updated = parsed.map((act) =>
          act && typeof act === 'object' && act.createdByAccountId === undefined
            ? { ...act, createdByAccountId: accountId }
            : act,
        )
        return JSON.stringify(updated)
      },
    },
  )

  // 5. Event Manager calendar event metadata
  migratePrefixedEmailKeys(
    storage,
    'lumiere-event-manager-calendar-meta-v1:',
    'lumiere-event-manager-calendar-meta-v2:',
    lookup,
    result,
  )

  // 6. Ground Crew notification read state (merge read ID sets without losing either)
  migratePrefixedEmailKeys(
    storage,
    'lumiere.gc.notificationsRead.',
    'lumiere.gc.notificationsRead.v2:',
    lookup,
    result,
    {
      validate: (raw) => Array.isArray(JSON.parse(raw)),
      merge: (legacyRaw, existingRaw) => {
        const legacyArr = JSON.parse(legacyRaw) as unknown[]
        const existingArr = JSON.parse(existingRaw) as unknown[]
        if (!Array.isArray(legacyArr) || !Array.isArray(existingArr)) return null
        const merged = Array.from(
          new Set([...existingArr, ...legacyArr].filter((x): x is string => typeof x === 'string')),
        )
        return merged.length === existingArr.length ? existingRaw : JSON.stringify(merged)
      },
    },
  )

  // 7. Mood board comments: backfill authorAccountId when unambiguous
  const commentsKey = 'lumiere-mood-board-comments-v1'
  const commentsRaw = safeGet(storage, commentsKey)
  if (commentsRaw) {
    try {
      const parsed = JSON.parse(commentsRaw) as Array<Record<string, unknown>>
      if (Array.isArray(parsed)) {
        let changed = false
        const updated = parsed.map((note) => {
          if (!note || typeof note !== 'object' || note.authorAccountId !== undefined) return note
          const resolved = resolveAccountByEmailUnambiguously(
            typeof note.authorEmail === 'string' ? note.authorEmail : null,
            lookup,
          )
          if (!resolved) {
            if (typeof note.authorEmail === 'string' && note.authorEmail.trim()) {
              result.unresolvedCount += 1
            }
            return note
          }
          changed = true
          return { ...note, authorAccountId: resolved.id }
        })
        if (changed) {
          if (safeSet(storage, commentsKey, JSON.stringify(updated))) {
            result.migratedKeys.push(commentsKey)
          } else {
            result.errors.push(`Failed to write ${commentsKey}`)
          }
        }
      }
    } catch {
      result.errors.push(`Malformed JSON at ${commentsKey}`)
    }
  }

  // 8. Operations store: backfill permanent *AccountId fields
  const opsRaw = safeGet(storage, OPERATIONS_STORAGE_KEY)
  if (opsRaw) {
    try {
      const parsed = JSON.parse(opsRaw) as OperationsStoreState
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.orderRequests)) {
        const backfilled = backfillOperationsAccountIds(parsed, lookup)
        result.unresolvedCount += backfilled.unresolvedCount
        if (backfilled.changed) {
          if (safeSet(storage, OPERATIONS_STORAGE_KEY, JSON.stringify(backfilled.state))) {
            result.migratedKeys.push(OPERATIONS_STORAGE_KEY)
          } else {
            result.errors.push(`Failed to write ${OPERATIONS_STORAGE_KEY}`)
          }
        }
      }
    } catch {
      result.errors.push(`Malformed JSON at ${OPERATIONS_STORAGE_KEY}`)
    }
  }

  const draftsKey = 'lumiere.operations.crewPlanDrafts.v1'
  const draftsRaw = safeGet(storage, draftsKey)
  if (draftsRaw) {
    try {
      const drafts = JSON.parse(draftsRaw)
      let changed = false
      for (const draft of Object.values(drafts) as Parameters<typeof linkDraftCrew>[0][]) {
        if (draft.crewIdsByAddress) continue
        const linked = linkDraftCrew(draft, false, lookup)
        // Leave unresolved selections intact in the original stored draft.
        if (JSON.stringify(linked.onsiteDraftEmails) !== JSON.stringify(draft.onsiteDraftEmails) ||
            JSON.stringify(linked.jobDrafts) !== JSON.stringify(draft.jobDrafts)) continue
        draft.crewIdsByAddress = linked.crewIdsByAddress
        changed = true
      }
      if (changed && !safeSet(storage, draftsKey, JSON.stringify(drafts))) result.errors.push('Failed to migrate crew plans')
    } catch {
      result.errors.push('Could not read saved crew plans')
    }
  }

  // 9. Session storage working copy migration (when signed-in account is known)
  if (typeof window.sessionStorage !== 'undefined') {
    const session = window.sessionStorage
    const keys = Array.from({ length: session.length }, (_, i) => session.key(i))
    for (const key of keys) {
      if (!key) continue
      const match = /^(lumiere-event-manager-working|lumiere-(?:approval|cancel)-handoff-v1):([^:]+)(:.*)?$/.exec(key)
      if (!match) continue
      const owner = resolveAccountByEmailUnambiguously(match[2], lookup)
      if (!owner) {
        result.unresolvedCount++
        continue
      }
      const prefix = match[1].replace(/-v1$/, '') + '-v2:'
      const target = prefix + owner.id + (match[3] ?? '')
      migrateExactKey(session, key, target, result)
      // A completed handoff must not be resurrected on a later reload.
      if (safeGet(session, target) === safeGet(session, key) && safeGet(session, key) !== null) {
        session.removeItem(key)
      }
    }
  }

  result.completed = result.errors.length === 0
  if (result.completed) {
    safeSet(storage, IDENTITY_MIGRATION_STATUS_KEY, JSON.stringify(result))
  }
  return result
}

export function getIdentityMigrationStatus(): IdentityMigrationResult | null {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return null
  const raw = safeGet(window.localStorage, IDENTITY_MIGRATION_STATUS_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw) as IdentityMigrationResult
  } catch {
    return null
  }
}

export async function runIdentityMigrationCoordinated(
  context?: StorageLockContext,
): Promise<IdentityMigrationResult> {
  return withOperationsAndAuthLocks(() => runIdentityMigration(), context)
}

export { migrateExactKey }
