import type { CrewPlanDraftRecord } from "../features/warehouse/modules/crewPlanDraftStorage"
import {
  buildAccountLookup,
  normalizeAccountId,
  normalizeEmailAddress,
  resolveAccountByEmailUnambiguously,
  resolveActorAccountId,
  sameAccountId,
  type AccountIdLike,
  type AccountIdentityRef,
  type AccountLookup,
} from "../auth/identity"
import { currentSession, isSessionLive } from "../auth/session"
import { accountName, getState as getAuthState, type Account, type Session } from "../auth/store"
import type { OperationsStoreState } from "./types"

export function currentAccountLookup(): AccountLookup {
  const auth = getAuthState()
  return buildAccountLookup(auth.accounts, auth.audit)
}

export function resolveOpsAccountId(
  actor: AccountIdentityRef | null | undefined,
  lookup: AccountLookup = currentAccountLookup(),
): number | undefined {
  return resolveActorAccountId(actor, lookup) ?? undefined
}

export function resolveOpsEmailAccountId(
  email: string | null | undefined,
  lookup: AccountLookup = currentAccountLookup(),
): number | undefined {
  return lookup.byEmail.get(normalizeEmailAddress(email))?.id
}

/**
 * Canonical worker/lead matching:
 * When `target.accountId` (or `target.accountIds`) is present, ONLY permanent
 * account IDs are compared. Only legacy records lacking any accountId fall back
 * to unambiguous email matching.
 */
export function matchesAccountRef(
  target: { accountId?: AccountIdLike; email?: string | null | undefined },
  actor: AccountIdentityRef | string,
  lookup?: AccountLookup,
): boolean {
  const actorRef: AccountIdentityRef =
    typeof actor === "string"
      ? { accountId: resolveOpsEmailAccountId(actor, lookup), email: actor }
      : actor
  const targetId = normalizeAccountId(target.accountId)
  const actorId = normalizeAccountId(actorRef.accountId)
  if (targetId !== null) {
    return actorId !== null && targetId === actorId
  }
  const activeLookup = lookup ?? currentAccountLookup()
  if (actorId !== null) {
    const resolved = resolveAccountByEmailUnambiguously(target.email, activeLookup)
    return resolved?.id === actorId
  }
  const targetEmail = normalizeEmailAddress(target.email)
  const actorEmail = normalizeEmailAddress(actorRef.email)
  return Boolean(targetEmail && actorEmail && targetEmail === actorEmail)
}

export function matchesAccountListRef(
  target: { accountIds?: readonly AccountIdLike[]; emails?: readonly string[] },
  actor: AccountIdentityRef | string,
  lookup?: AccountLookup,
): boolean {
  const actorRef: AccountIdentityRef =
    typeof actor === "string"
      ? { accountId: resolveOpsEmailAccountId(actor, lookup), email: actor }
      : actor
  const actorId = normalizeAccountId(actorRef.accountId)
  const validIds = (target.accountIds ?? [])
    .map((id) => normalizeAccountId(id))
    .filter((id): id is number => id !== null)
  if (validIds.length > 0) {
    return actorId !== null && validIds.includes(actorId)
  }
  const actorEmail = normalizeEmailAddress(actorRef.email)
  if (actorId !== null) {
    const activeLookup = lookup ?? currentAccountLookup()
    return (target.emails ?? []).some((email) => {
      const resolved = resolveAccountByEmailUnambiguously(email, activeLookup)
      return resolved !== null && resolved.id === actorId
    })
  }
  return Boolean(
    actorEmail &&
      (target.emails ?? []).some((email) => normalizeEmailAddress(email) === actorEmail),
  )
}

export function toActorIdentityRef(
  actorOrEmail: AccountIdentityRef | string | null | undefined,
  lookup: AccountLookup = currentAccountLookup(),
): AccountIdentityRef {
  if (!actorOrEmail) return {}
  if (typeof actorOrEmail === "string") {
    return {
      accountId: resolveOpsEmailAccountId(actorOrEmail, lookup),
      email: actorOrEmail,
    }
  }
  return {
    accountId: normalizeAccountId(actorOrEmail.accountId) ?? resolveOpsEmailAccountId(actorOrEmail.email, lookup),
    email: actorOrEmail.email,
  }
}

// Only these internal references participate in account ownership. In particular,
// clientEmail, vendor contacts, free text and names never identify an account.
const liveFields = new Set(["crewEmail", "teamLeadEmail", "productionLeadEmail", "inheritedLeadEmail"])
const snapshotFields = new Set([
  "approvedByEmail", "addedByEmail", "removedByEmail", "completedByEmail", "cancelledByEmail",
  "submittedByEmail", "submittedByLeadEmail", "enteredByEmail", "sentBackByEmail", "actorEmail",
  "previousLeadEmail", "newLeadEmail", "changedByEmail", "confirmedByEmail", "closedByEmail",
  "verifiedByEmail", "requestedByEmail", "resolvedByEmail", "decidedByEmail", "adjustedByEmail",
  "preparedByEmail", "recordedByEmail", "allocatedByEmail", "createdByEmail", "departedByEmail",
  "loadedByEmail", "deliveredByEmail", "returnStartedByEmail", "returnDepartedByEmail",
])
const listFields = new Set(["assignedCrewEmails", "participantEmails", "responsibleCrewEmails"])
type Row = Record<string, unknown>
type OriginalLinks = WeakMap<object, Row>

function visitLinks(value: unknown, visit: (row: Row, key: string) => void) {
  if (!value || typeof value !== "object") return
  if (Array.isArray(value)) {
    for (const item of value) visitLinks(item, visit)
    return
  }
  const row = value as Row
  for (const key of Object.keys(row)) {
    if (liveFields.has(key) || snapshotFields.has(key) || listFields.has(key)) visit(row, key)
    else if (typeof row[key] === "object") visitLinks(row[key], visit)
  }
}

// Distinguish an intentional roster edit from a change to the user's login.
// Use object identity so reordering/inserting rows never reassigns their owners.
export function captureOperationLinks(draft: OperationsStoreState): OriginalLinks {
  const links: OriginalLinks = new WeakMap()
  visitLinks(draft, (row, key) => {
    const original = links.get(row) ?? {}
    const value = row[key]
    original[key] = Array.isArray(value) ? [...value] : value
    links.set(row, original)
  })
  return links
}

export function backfillOperationsAccountIds(
  state: OperationsStoreState,
  lookup: AccountLookup = currentAccountLookup(),
  originals?: OriginalLinks,
): { state: OperationsStoreState; changed: boolean; unresolvedCount: number } {
  const next = originals ? state : structuredClone(state)
  let changed = false
  let unresolvedCount = 0
  visitLinks(next, (row, key) => {
    const original = originals?.get(row)
    const value = row[key]
    const list = listFields.has(key)
    const idKey = key.replace(/Email(s?)$/, "AccountId$1")
    const stored = row[idKey]
    const edited = !!original && (list
      ? JSON.stringify(original[key]) !== JSON.stringify(value)
      : original[key] !== value)
    const resolve = (email: string) => {
      // New selections come from the current directory. Historical records
      // must also pass the previous-owner check.
      const account = originals && (edited || !original)
        ? lookup.byEmail.get(normalizeEmailAddress(email))
        : resolveAccountByEmailUnambiguously(email, lookup)
      if (!account && email) unresolvedCount++
      return account
    }
    const set = (field: string, v: unknown) => {
      if (row[field] === v || (Array.isArray(v) && JSON.stringify(row[field]) === JSON.stringify(v))) return
      row[field] = v
      changed = true
    }
    if (list) {
      if (!Array.isArray(value)) {
        if (edited) set(idKey, undefined)
        return
      }
      const ids = !edited && Array.isArray(stored)
        ? stored.map(normalizeAccountId).filter((id): id is number => id !== null)
        : []
      if (ids.length) {
        // Never union stored IDs with today's owners of their old addresses.
        const emails = ids.map(id => lookup.byId.get(id)?.email)
        if (emails.every(Boolean) && emails.length === value.length) set(key, emails)
        return
      }
      const resolved = value.map(email => resolve(email)?.id)
      if (resolved.length && resolved.every(Boolean)) set(idKey, resolved)
      else if (edited) set(idKey, undefined)
      return
    }
    if (!value || typeof value !== "string") {
      if (edited) set(idKey, undefined)
      return
    }
    const id = edited ? null : normalizeAccountId(stored as AccountIdLike)
    const owner = id === null ? resolve(value) : lookup.byId.get(id)
    if (!owner) {
      if (edited) set(idKey, undefined)
      return
    }
    if (id === null) set(idKey, owner.id)
    if (liveFields.has(key) && value !== owner.email) {
      // Keep the original address available for historical reporting.
      if (!row[key + "AtAssignment"]) set(key + "AtAssignment", value)
      set(key, owner.email)
    }
  })
  return { state: changed ? next : state, changed, unresolvedCount }
}

export const ACCOUNT_VERIFICATION_ERROR =
  "Unable to verify your account. Please sign in again."

export function verifyAuthenticatedWarehouseManager(
  suppliedActor?: {
    accountId?: AccountIdLike
    name?: string | null
    email?: string | null
    role?: string | null
  } | null,
):
  | {
      ok: true
      account: Account
      session: Session
      actor: {
        accountId: number
        name: string
        email: string
        role: "Warehouse Operations Manager"
      }
    }
  | { ok: false; error: string } {
  const session = currentSession()
  if (!session || session.status !== "active" || !isSessionLive(session)) {
    return { ok: false, error: ACCOUNT_VERIFICATION_ERROR }
  }

  const auth = getAuthState()
  const account = auth.accounts.find((a) => a.id === session.accountId)
  if (
    !account ||
    account.status !== "Active" ||
    Boolean(account.deletedAt) ||
    normalizeAccountId(account.id) === null
  ) {
    return { ok: false, error: ACCOUNT_VERIFICATION_ERROR }
  }

  if (
    account.role !== "Warehouse Operations Manager" ||
    session.role !== "Warehouse Operations Manager"
  ) {
    return { ok: false, error: ACCOUNT_VERIFICATION_ERROR }
  }

  if (suppliedActor !== undefined && suppliedActor !== null) {
    const suppliedId = normalizeAccountId(suppliedActor.accountId)
    if (suppliedId === null || suppliedId !== account.id) {
      return { ok: false, error: ACCOUNT_VERIFICATION_ERROR }
    }
    if (
      suppliedActor.role !== undefined &&
      suppliedActor.role !== null &&
      suppliedActor.role !== "Warehouse Operations Manager"
    ) {
      return { ok: false, error: ACCOUNT_VERIFICATION_ERROR }
    }
    const suppliedEmail = normalizeEmailAddress(suppliedActor.email)
    if (
      suppliedEmail &&
      suppliedEmail !== normalizeEmailAddress(account.email)
    ) {
      return { ok: false, error: ACCOUNT_VERIFICATION_ERROR }
    }
  }

  return {
    ok: true,
    account,
    session,
    actor: {
      accountId: account.id,
      name: accountName(account),
      email: account.email,
      role: "Warehouse Operations Manager",
    },
  }
}

export { sameAccountId, normalizeAccountId }

// The planner still displays current addresses. Store their owners alongside
// the draft so a later address change cannot change the selected people.
export function linkDraftCrew(draft: CrewPlanDraftRecord, saving = false, lookup = currentAccountLookup()): CrewPlanDraftRecord {
  const crewIdsByAddress: Record<string, number> = {}
  const resolveSlot = (value: string, explicitId?: number | null): { email: string; id: number | undefined } => {
    if (!value) return { email: value, id: undefined }
    const email = value.trim().toLowerCase()
    const id = normalizeAccountId(explicitId) ?? normalizeAccountId(draft.crewIdsByAddress?.[email])
    if (id !== null) {
      const account = lookup.byId.get(id)
      if (!account) {
        // Keep the original permanent ID mapped to the prior address so email reuse never steals it.
        crewIdsByAddress[email] = id
        return { email: value, id }
      }
      const nextEmail = normalizeEmailAddress(account.email)
      crewIdsByAddress[nextEmail] = account.id
      return { email: nextEmail, id: account.id }
    }
    // Never resolve an unlinked email by current registry ownership alone (even when saving):
    // require unambiguous ownership so a reused email never hijacks a legacy draft.
    const account = resolveAccountByEmailUnambiguously(email, lookup)
    if (!account) {
      return { email: value, id: undefined }
    }
    const nextEmail = normalizeEmailAddress(account.email)
    crewIdsByAddress[nextEmail] = account.id
    return { email: nextEmail, id: account.id }
  }

  const onsiteSlots = draft.onsiteDraftEmails.map((em, idx) =>
    resolveSlot(em, draft.onsiteDraftAccountIds?.[idx]),
  )
  const onsiteLeadSlot = resolveSlot(draft.onsiteLeadDraft, draft.onsiteLeadAccountId)
  const hasOnsiteIds = Boolean(draft.onsiteDraftAccountIds) || (saving && onsiteSlots.some((s) => s.id !== undefined))
  const hasOnsiteLeadId = draft.onsiteLeadAccountId !== undefined || (saving && onsiteLeadSlot.id !== undefined)

  return {
    ...draft,
    onsiteDraftEmails: onsiteSlots.map((s) => s.email),
    ...(hasOnsiteIds ? { onsiteDraftAccountIds: onsiteSlots.map((s) => s.id) } : {}),
    onsiteLeadDraft: onsiteLeadSlot.email,
    ...(hasOnsiteLeadId ? { onsiteLeadAccountId: onsiteLeadSlot.id } : {}),
    jobDrafts: Object.fromEntries(Object.entries(draft.jobDrafts).map(([key, job]) => {
      const partSlots = job.participants.map((em, idx) =>
        resolveSlot(em, job.participantAccountIds?.[idx]),
      )
      const leadSlot = resolveSlot(job.leadEmail, job.leadAccountId)
      const hasPartIds = Boolean(job.participantAccountIds) || (saving && partSlots.some((s) => s.id !== undefined))
      const hasLeadId = job.leadAccountId !== undefined || (saving && leadSlot.id !== undefined)
      return [
        key,
        {
          ...job,
          participants: partSlots.map((s) => s.email),
          ...(hasPartIds ? { participantAccountIds: partSlots.map((s) => s.id) } : {}),
          leadEmail: leadSlot.email,
          ...(hasLeadId ? { leadAccountId: leadSlot.id } : {}),
        },
      ]
    })),
    crewIdsByAddress,
  }
}
