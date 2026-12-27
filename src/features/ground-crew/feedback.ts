import { useNotify as useRawNotify } from "../../components/ui/Notifications"
import {
  getOperationsPersistenceWarning,
  OPERATIONS_PERSISTENCE_WARNING_TEXT,
} from "../../operations/store"
export function useGroundCrewNotify() {
  const raw = useRawNotify()
  return (text: string, tone: "error" | "success" = "error") => {
    const warning = getOperationsPersistenceWarning()
    if (warning && !/not saved/i.test(text)) {
      raw({ tone: "error", text: OPERATIONS_PERSISTENCE_WARNING_TEXT })
      return
    }
    raw({ tone, text })
  }
}

export function notifyGroundCrewResult(
  notify: (text: string, tone?: "error" | "success") => void,
  res: {
    ok: boolean
    error?: string
    savedToStorage?: boolean
    alreadyRecorded?: boolean
    alreadyConfirmed?: boolean
  },
  successText = "Saved.",
): boolean {
  if (!res.ok) {
    notify(res.error || "Action failed.")
    return false
  }
  if (res.savedToStorage === false || getOperationsPersistenceWarning()) {
    notify(OPERATIONS_PERSISTENCE_WARNING_TEXT)
    return false
  }
  if (res.alreadyRecorded || res.alreadyConfirmed) {
    notify("Already recorded.", "success")
    return true
  }
  if (successText) notify(successText, "success")
  return true
}
