import type { ReactNode } from "react"
import { ChevronRight, Lock } from "lucide-react"

export type RowTone = "done" | "open" | "urgent" | "locked"

export function WorkRow({
  icon,
  title,
  detail,
  status,
  tone,
  onOpen,
  disabled = false,
  showLock = false,
}: {
  icon: ReactNode
  title: string
  detail: string
  status: string
  tone: RowTone
  onOpen?: () => void
  disabled?: boolean
  showLock?: boolean
}) {
  const locked = showLock && tone === "locked"
  return (
    <button
      type="button"
      className="flat-row work-row"
      disabled={disabled || !onOpen}
      onClick={onOpen}
    >
      <span className="flat-icon">{icon}</span>
      <span className="flat-row-main">
        <b>{title}</b>
        <small>{detail}</small>
      </span>
      <span className="work-status" data-tone={tone}>
        {locked && <Lock size={13} aria-hidden="true" />}
        {status}
      </span>
      {onOpen && !locked && (
        <ChevronRight className="row-chevron" size={17} aria-hidden="true" />
      )}
    </button>
  )
}
