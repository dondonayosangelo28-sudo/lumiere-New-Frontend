import type { Account, AuditEvent } from './store'

export type AccountIdLike = number | string | null | undefined

export interface AccountIdentityRef {
  accountId?: AccountIdLike
  email?: string | null | undefined
}

export interface AccountLookup {
  byId: Map<number, Account>
  byEmail: Map<string, Account | null>
  historicalByEmail: Map<string, Account | null>
}

export function normalizeEmailAddress(email: string | null | undefined): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : ''
}

/**
 * Standardizes numeric and string representations of permanent account IDs.
 * Returns null for missing, empty, non-finite, or non-positive values.
 */
export function normalizeAccountId(id: AccountIdLike): number | null {
  if (typeof id === 'number') {
    return Number.isInteger(id) && id > 0 ? id : null
  }
  if (typeof id === 'string') {
    const trimmed = id.trim()
    if (!trimmed || !/^\d+$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

export function sameAccountId(a: AccountIdLike, b: AccountIdLike): boolean {
  const na = normalizeAccountId(a)
  const nb = normalizeAccountId(b)
  return na !== null && nb !== null && na === nb
}

export function accountIdKey(id: AccountIdLike): string | null {
  const normalized = normalizeAccountId(id)
  return normalized !== null ? String(normalized) : null
}

export function requireAccountId(id: AccountIdLike): number {
  const normalized = normalizeAccountId(id)
  if (normalized === null) throw new Error('An account ID is required for personal records.')
  return normalized
}

/**
 * Builds an immutable lookup index for permanent account IDs and unambiguous
 * email resolution (including unambiguous historical email changes from audit logs).
 */
export function buildAccountLookup(
  accounts: readonly Account[],
  audit: readonly AuditEvent[] = [],
): AccountLookup {
  const byId = new Map<number, Account>()
  const byEmail = new Map<string, Account | null>()
  const historicalByEmail = new Map<string, Account | null>()

  for (const account of accounts) {
    const id = normalizeAccountId(account.id)
    if (id !== null && !byId.has(id)) {
      byId.set(id, account)
    }
    const email = normalizeEmailAddress(account.email)
    if (!email) continue
    if (!byEmail.has(email)) {
      byEmail.set(email, account)
    } else {
      // Duplicate email in registry -> ambiguous, never guess
      byEmail.set(email, null)
    }
  }

  function remember(email: string, account: Account) {
    const key = normalizeEmailAddress(email)
    if (!key) return
    if (!historicalByEmail.has(key)) historicalByEmail.set(key, account)
    else if (historicalByEmail.get(key)?.id !== account.id) historicalByEmail.set(key, null)
  }
  for (const account of accounts) {
    for (const email of account.previousEmails ?? []) remember(email, account)
  }
  for (const event of audit) {
    if (event.action !== 'Account edited' || event.target.type !== 'account' || !event.changes?.length) continue
    const targetId = normalizeAccountId(event.target.id)
    if (targetId === null) continue
    const account = byId.get(targetId)
    if (!account) continue
    for (const change of event.changes) {
      if (change.field !== 'Email' || !change.from) continue
      remember(change.from, account)
    }
  }

  return { byId, byEmail, historicalByEmail }
}

export function resolveAccountById(
  id: AccountIdLike,
  accountsOrLookup: readonly Account[] | AccountLookup,
): Account | null {
  const normalized = normalizeAccountId(id)
  if (normalized === null) return null
  if (Array.isArray(accountsOrLookup)) {
    return accountsOrLookup.find((a) => normalizeAccountId(a.id) === normalized) ?? null
  }
  return (accountsOrLookup as AccountLookup).byId.get(normalized) ?? null
}

/**
 * Resolves a legacy email-only reference against the account registry only when
 * ownership is unambiguous. Returns null if missing, unknown, or ambiguous.
 */
export function resolveAccountByEmailUnambiguously(
  email: string | null | undefined,
  accountsOrLookup: readonly Account[] | AccountLookup,
): Account | null {
  const normalized = normalizeEmailAddress(email)
  if (!normalized) return null
  const lookup = Array.isArray(accountsOrLookup)
    ? buildAccountLookup(accountsOrLookup)
    : (accountsOrLookup as AccountLookup)
  if (lookup.byEmail.has(normalized)) {
    const current = lookup.byEmail.get(normalized)
    if (lookup.historicalByEmail.has(normalized) && lookup.historicalByEmail.get(normalized)?.id !== current?.id) return null
    return current ?? null
  }
  if (lookup.historicalByEmail.has(normalized)) {
    return lookup.historicalByEmail.get(normalized) ?? null
  }
  return null
}

export function resolveActorAccountId(
  actor: AccountIdentityRef | null | undefined,
  accountsOrLookup: readonly Account[] | AccountLookup,
): number | null {
  if (!actor) return null
  const direct = normalizeAccountId(actor.accountId)
  if (direct !== null) {
    return resolveAccountById(direct, accountsOrLookup)?.id ?? direct
  }
  return resolveAccountByEmailUnambiguously(actor.email, accountsOrLookup)?.id ?? null
}

/**
 * Canonical ownership/assignment check.
 * When `target.accountId` is present, ONLY permanent account IDs are compared
 * (so a new account reusing an old email never inherits prior records).
 * For legacy records without `accountId`, resolves email unambiguously only if
 * `accountsOrLookup` is provided, or falls back to normalized email if no ID exists.
 */
export function accountMatches(
  target: AccountIdentityRef,
  actor: AccountIdentityRef,
  accountsOrLookup?: readonly Account[] | AccountLookup,
): boolean {
  const targetId = normalizeAccountId(target.accountId)
  const actorId = normalizeAccountId(actor.accountId)
  if (targetId !== null) {
    return actorId !== null && targetId === actorId
  }
  if (actorId !== null && !accountsOrLookup) return false
  if (accountsOrLookup && actorId !== null) {
    const resolved = resolveAccountByEmailUnambiguously(target.email, accountsOrLookup)
    return resolved !== null && resolved.id === actorId
  }
  const targetEmail = normalizeEmailAddress(target.email)
  const actorEmail = normalizeEmailAddress(actor.email)
  return Boolean(targetEmail && actorEmail && targetEmail === actorEmail)
}

export function resolveAccountDisplay(
  ref: AccountIdentityRef & { name?: string | null },
  accountsOrLookup: readonly Account[] | AccountLookup,
): { accountId: number | null; name: string; email: string } {
  const account =
    resolveAccountById(ref.accountId, accountsOrLookup) ??
    (normalizeAccountId(ref.accountId) === null
      ? resolveAccountByEmailUnambiguously(ref.email, accountsOrLookup)
      : null)
  if (account) {
    return {
      accountId: account.id,
      name:
        account.displayName?.trim() ||
        `${account.firstName} ${account.lastName}`.trim() ||
        account.email,
      email: account.email,
    }
  }
  return {
    accountId: normalizeAccountId(ref.accountId),
    name: ref.name?.trim() || ref.email?.trim() || 'Unknown user',
    email: normalizeEmailAddress(ref.email),
  }
}
