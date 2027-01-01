/**
 * Standardized browser storage error classification, persistence verification,
 * and user-facing error messages across Lumiere.
 */

export type StorageFailureCode =
  | "quota_exceeded"
  | "storage_unavailable"
  | "serialization_failed"
  | "corrupted_data"
  | "conflict"
  | "pending_recovery"
  | "write_failed"

export const STORAGE_MESSAGES = {
  quotaExceeded: "Storage is full. Free up space and try again.",
  saveFailed: "Unable to save your changes. Please try again.",
  sessionOnly: "Changes haven’t been saved. Keep this page open and try again.",
  unavailable: "Storage is unavailable. Check your browser settings and try again.",
  conflict: "This record has changed. Refresh and review the latest version.",
  pendingRecovery: "A previous update is pending recovery. Please try again later.",
  evidenceFailed: "Unable to save the photo. Please try again.",
  retrySuccess: "Changes saved successfully.",
} as const

export function classifyStorageError(err: unknown): StorageFailureCode {
  if (err instanceof Error) {
    if (
      err.name === "QuotaExceededError" ||
      err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      /quota|storage is full/i.test(err.message)
    ) {
      return "quota_exceeded"
    }
    if (
      err.name === "SecurityError" ||
      /access is denied|storage is unavailable|disabled/i.test(err.message)
    ) {
      return "storage_unavailable"
    }
    if (
      err instanceof TypeError ||
      /circular|serialize|json/i.test(err.message)
    ) {
      return "serialization_failed"
    }
  }
  return "write_failed"
}

export function getStorageErrorMessage(
  err: unknown,
  fallback: string = STORAGE_MESSAGES.saveFailed,
): string {
  const code = classifyStorageError(err)
  if (code === "quota_exceeded") return STORAGE_MESSAGES.quotaExceeded
  if (code === "storage_unavailable") return STORAGE_MESSAGES.unavailable
  return fallback
}

export function isStorageAvailable(storage: Storage | undefined): storage is Storage {
  if (!storage) return false
  try {
    return typeof storage.getItem === "function" && typeof storage.setItem === "function"
  } catch {
    return false
  }
}

export function verifiedStorageSetItem(
  storage: Storage,
  key: string,
  serialized: string,
): void {
  storage.setItem(key, serialized)
  if (storage.getItem(key) !== serialized) {
    throw new Error("Failed to verify persisted browser storage record.")
  }
}
