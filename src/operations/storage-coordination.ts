/**
 * Browser-level storage coordination using the Web Locks API (`navigator.locks`)
 * with an in-tab promise-queue fallback for unsupported environments.
 *
 * Lock acquisition order is fixed to prevent deadlocks:
 *   1. LUMIERE_LOCK_OPS
 *   2. LUMIERE_LOCK_AUTH
 */

export const LUMIERE_LOCK_OPS = "lumiere.storage.operations.v1"
export const LUMIERE_LOCK_AUTH = "lumiere.storage.auth.v1"

export interface StorageLockContext {
  readonly id: symbol
}

interface ActiveContextState {
  locks: Set<string>
  active: boolean
}

const inTabQueues = new Map<string, Promise<unknown>>()
const activeContexts = new WeakMap<StorageLockContext, ActiveContextState>()

export function isWebLocksSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.locks !== "undefined" &&
    typeof navigator.locks.request === "function"
  )
}

export function isHoldingStorageLock(
  lockName: string,
  context?: StorageLockContext,
): boolean {
  if (!context) return false
  const state = activeContexts.get(context)
  return Boolean(state?.active && state.locks.has(lockName))
}

function runWithInTabQueue<T>(lockName: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = inTabQueues.get(lockName) ?? Promise.resolve()
  const run = prev.then(
    () => fn(),
    () => fn(),
  )
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  inTabQueues.set(lockName, tail)
  tail.finally(() => {
    if (inTabQueues.get(lockName) === tail) {
      inTabQueues.delete(lockName)
    }
  })
  return run
}

function acquireExclusiveLock<T>(
  lockName: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  if (isWebLocksSupported()) {
    return navigator.locks.request(lockName, { mode: "exclusive" }, () =>
      fn(),
    ) as Promise<T>
  }
  return runWithInTabQueue(lockName, fn)
}

/**
 * Acquires an exclusive browser lock (via Web Locks when supported, or an in-tab
 * async mutex fallback) for the duration of `fn`.
 *
 * Re-entrancy is strictly scoped to an explicit active `StorageLockContext`
 * passed down within the same transaction. Unrelated operations that do not
 * present an active owning context always wait in the lock queue.
 */
export async function withStorageLock<T>(
  lockName: string,
  fn: (context: StorageLockContext) => Promise<T> | T,
  context?: StorageLockContext,
): Promise<T> {
  if (context !== undefined) {
    const state = activeContexts.get(context)
    if (!state || !state.active) {
      throw new Error("Storage lock context is invalid or has already completed.")
    }
    if (
      lockName === LUMIERE_LOCK_OPS &&
      state.locks.has(LUMIERE_LOCK_AUTH) &&
      !state.locks.has(LUMIERE_LOCK_OPS)
    ) {
      throw new Error(
        "Lock acquisition order violation: LUMIERE_LOCK_OPS must be acquired before LUMIERE_LOCK_AUTH.",
      )
    }
    if (state.locks.has(lockName)) {
      return await fn(context)
    }
    return acquireExclusiveLock(lockName, async () => {
      state.locks.add(lockName)
      try {
        return await fn(context)
      } finally {
        state.locks.delete(lockName)
      }
    })
  }

  const txContext: StorageLockContext = { id: Symbol("lumiere.storage.tx") }
  return acquireExclusiveLock(lockName, async () => {
    const state: ActiveContextState = {
      locks: new Set<string>([lockName]),
      active: true,
    }
    activeContexts.set(txContext, state)
    try {
      return await fn(txContext)
    } finally {
      state.locks.delete(lockName)
      state.active = false
      activeContexts.delete(txContext)
    }
  })
}

/**
 * Acquires both operations and authentication locks in canonical order
 * (`LUMIERE_LOCK_OPS` -> `LUMIERE_LOCK_AUTH`) to prevent deadlocks.
 */
export async function withOperationsAndAuthLocks<T>(
  fn: (context: StorageLockContext) => Promise<T> | T,
  context?: StorageLockContext,
): Promise<T> {
  return withStorageLock(
    LUMIERE_LOCK_OPS,
    (ctx) => withStorageLock(LUMIERE_LOCK_AUTH, fn, ctx),
    context,
  )
}
