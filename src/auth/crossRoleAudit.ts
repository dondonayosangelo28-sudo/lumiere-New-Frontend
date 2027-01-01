import { resolveAccountById, resolveAccountByEmailUnambiguously } from './identity'
import {
  LUMIERE_LOCK_AUTH,
  withStorageLock,
  type StorageLockContext,
} from '../operations/storage-coordination'
import {
  isRole,
  normalizeEmail,
  recordAudit,
  update,
  type Account,
  type ActorRole,
  type AuditAction,
  type AuditActor,
  type AuditChange,
  type AuditEvent,
} from './store'

export type WorkflowAuditActorInput = {
  accountId?: number | string | null
  email?: string | null
  name?: string | null
  role?: string | null
}

/**
 * Records a cross-role workflow audit event in the shared store after an operation succeeds.
 * Resolves the actor from the prototype account store when present, or preserves the supplied
 * actor name/email/role so non-admin workflows appear cleanly in System Admin -> Audit Logs.
 */
export function recordWorkflowAudit(input: {
  actor?: WorkflowAuditActorInput | null
  fallbackRole?: ActorRole
  action: AuditAction
  target: AuditEvent['target']
  description: string
  changes?: AuditChange[]
  operationId?: string
  requirePersistence?: boolean
}) {
  const email = input.actor?.email ? normalizeEmail(input.actor.email) : ''
  update(
    (draft) => {
      let matched: Account | null = input.actor?.accountId != null
        ? resolveAccountById(input.actor.accountId, draft.accounts)
        : resolveAccountByEmailUnambiguously(email, draft.accounts)
      if (!matched && !email && input.actor?.accountId == null && input.fallbackRole) {
        const activeSess = [...draft.sessions].reverse().find((s) => s.status === 'active' && s.role === input.fallbackRole)
        if (activeSess) {
          matched = draft.accounts.find((a) => a.id === activeSess.accountId) ?? null
        }
      }
      const role: ActorRole = matched
        ? matched.role
        : input.actor?.role && isRole(input.actor.role)
          ? input.actor.role
          : (input.fallbackRole ?? 'System')
      const actorObj: AuditActor & { name?: string; email?: string | null } = {
        account: matched,
        role,
        name: input.actor?.name?.trim() || undefined,
        email: email || null,
      }
      recordAudit(draft, {
        actor: actorObj,
        action: input.action,
        target: input.target,
        description: input.description,
        changes: input.changes,
        operationId: input.operationId,
      })
    },
    Boolean(input.requirePersistence),
  )
}

export async function recordWorkflowAuditCoordinated(
  input: {
    actor?: WorkflowAuditActorInput | null
    fallbackRole?: ActorRole
    action: AuditAction
    target: AuditEvent['target']
    description: string
    changes?: AuditChange[]
    operationId?: string
    requirePersistence?: boolean
  },
  context?: StorageLockContext,
): Promise<void> {
  return withStorageLock(
    LUMIERE_LOCK_AUTH,
    () => recordWorkflowAudit(input),
    context,
  )
}
