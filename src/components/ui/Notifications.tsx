import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import { Check, CircleAlert, X } from "lucide-react"
import {
  getTopOverlay,
  subscribeTopOverlay,
} from "../overlay/OverlayLayer"

export const TOAST_DURATION = 4000
export type Notification = {
  tone: "success" | "error"
  text: string
  dismissOnContextChange?: boolean
  action?: {
    label: string
    onClick: () => void
  }
}
type Toast = Notification & {
  id: number
  createdAt: number
  expiresAt: number
}
const NotificationContext = createContext<((
  notification: Notification,
) => void) | null>(null)
let nextId = 0

export function useNotify() {
  const notify = useContext(NotificationContext)
  if (!notify) throw new Error("Notifications require NotificationProvider.")
  return notify
}

// Extracted from the Admin overview toast; all accounts share its layout and timing.
function AdminToast({
  toast,
  dismiss,
}: {
  toast: Toast
  dismiss: (id: number) => void
}) {
  const [mountElapsed] = useState(() =>
    Math.min(TOAST_DURATION, Math.max(0, Date.now() - toast.createdAt)),
  )
  const isError = toast.tone === "error"
  const iconColour = isError ? "#ef4444" : "#07bc0c"
  const barFillColour = isError ? "#dc2626" : "#07bc0c"
  const barTrackColour = isError
    ? "rgba(239, 68, 68, 0.25)"
    : "rgba(7, 188, 12, 0.25)"
  return (
    <div
      role={isError ? "alert" : "status"}
      className={`pointer-events-auto relative flex min-h-[64px] w-full items-center overflow-hidden rounded-[6px] border border-white/[0.08] bg-[#1b1b1b] text-[#ededed] shadow-[0_10px_28px_rgba(0,0,0,0.45)]${
        mountElapsed < 50 ? " animate-toast-in" : ""
      }`}
    >
      <div className="flex w-full items-center gap-3 px-3.5 pt-3.5 pb-[18px] pr-9 text-[14px] font-medium leading-5">
        <span
          className="grid size-[22px] shrink-0 place-items-center rounded-full"
          style={{
            backgroundColor: iconColour,
            color: isError ? "#ffffff" : "#141414",
          }}
        >
          {isError ? (
            <CircleAlert size={13} strokeWidth={2.75} aria-hidden />
          ) : (
            <Check size={13} strokeWidth={2.75} aria-hidden />
          )}
        </span>
        <span className="min-w-0 break-words">{toast.text}</span>
        {toast.action && (
          <button
            type="button"
            className="shrink-0 text-[#ffffff] underline underline-offset-2"
            onClick={() => {
              toast.action!.onClick()
              dismiss(toast.id)
            }}
          >
            {toast.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => dismiss(toast.id)}
        className="absolute right-2 top-2 grid size-5 place-items-center rounded text-[#8e8e8e] transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white/70"
      >
        <X size={14} strokeWidth={2.25} aria-hidden />
      </button>
      <span
        className="absolute inset-x-0 bottom-0 h-[4px]"
        style={{ backgroundColor: barTrackColour }}
        aria-hidden
      >
        <span
          className="block h-full w-full animate-shrink"
          style={{
            backgroundColor: barFillColour,
            animationDuration: `${TOAST_DURATION}ms`,
            animationDelay: `-${mountElapsed}ms`,
          }}
        />
      </span>
    </div>
  )
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const timers = useRef(new Map<number, number>())
  const topOverlay = useSyncExternalStore(
    subscribeTopOverlay,
    getTopOverlay,
    () => null,
  )

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timers.current.delete(id)
    }
    setToasts((items) => items.filter((t) => t.id !== id))
  }, [])

  const notify = useCallback((notification: Notification) => {
    const now = Date.now()
    const toast: Toast = {
      ...notification,
      id: ++nextId,
      createdAt: now,
      expiresAt: now + TOAST_DURATION,
    }
    const timer = window.setTimeout(() => {
      timers.current.delete(toast.id)
      setToasts((items) => items.filter((t) => t.id !== toast.id))
    }, TOAST_DURATION)
    timers.current.set(toast.id, timer)
    setToasts((items) => [...items, toast])
  }, [])

  useEffect(() => {
    const dismissContextToasts = () => {
      setToasts((items) => {
        let changed = false
        const next = items.filter((t) => {
          if (!t.dismissOnContextChange) return true
          changed = true
          const timer = timers.current.get(t.id)
          if (timer !== undefined) {
            window.clearTimeout(timer)
            timers.current.delete(t.id)
          }
          return false
        })
        return changed ? next : items
      })
    }
    window.addEventListener("app:navigate", dismissContextToasts)
    window.addEventListener("app:overlay-open", dismissContextToasts)
    return () => {
      window.removeEventListener("app:navigate", dismissContextToasts)
      window.removeEventListener("app:overlay-open", dismissContextToasts)
    }
  }, [])

  useEffect(
    () => () => {
      timers.current.forEach((timer) => window.clearTimeout(timer))
      timers.current.clear()
    },
    [],
  )

  const portalTarget = topOverlay ? topOverlay.portalHost : document.body

  return (
    <NotificationContext.Provider value={notify}>
      {children}
      {createPortal(
        <div className="pointer-events-none fixed left-[max(16px,env(safe-area-inset-left))] right-[max(16px,env(safe-area-inset-right))] top-[calc(84px+env(safe-area-inset-top))] z-[110] mx-auto flex max-w-[320px] flex-col gap-2">
          {toasts.map((toast) => (
            <AdminToast key={toast.id} toast={toast} dismiss={dismiss} />
          ))}
        </div>,
        portalTarget,
      )}
    </NotificationContext.Provider>
  )
}
