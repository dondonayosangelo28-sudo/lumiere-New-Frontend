import { type ReactNode } from "react"
import { ChevronRight } from "lucide-react"
import type { ReferencePhoto } from "./reference-photos"

type HistoryEntry = { at: number; count: number; change: number }
export type HomeAsset = {
  id: string
  name: string
  eventIndex: number
  canUpdate: boolean
  verified: boolean
  inReview: boolean
  starts: string
  total: number
  count: number
  updatedAt: number | null
  referencePhotos?: ReferencePhoto[]
  history: HistoryEntry[]
}

export type ProductionStore = {
  saveAsset: (id: string, count: number) => boolean | Promise<boolean>
  needsUpdate: (asset: HomeAsset) => boolean
}
export function ProductionDisclosure({
  id,
  icon,
  label,
  count,
  open,
  onToggle,
  children,
}: {
  id: string
  icon: ReactNode
  label: string
  count: number
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <div className="production-disclosure">
      <button
        type="button"
        className="production-disclosure-trigger"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
      >
        <span className="production-disclosure-label">
          {icon}
          <span>
            {label}{" "}
            <span className="production-disclosure-count">· {count}</span>
          </span>
        </span>
        <ChevronRight
          className={`row-chevron home-chevron ${open ? "open" : ""}`}
          size={16}
        />
      </button>
      <div className="production-disclosure-reveal" data-open={open}>
        <div className="production-disclosure-body" id={id} inert={!open}>
          {children}
        </div>
      </div>
    </div>
  )
}

export function productionStatus(asset: HomeAsset, urgent: boolean) {
  if (asset.verified) return "Done"
  if (asset.inReview) return "In review"
  if (asset.count === asset.total) return asset.canUpdate ? "Verify" : "Awaiting lead"
  return urgent ? "Update needed" : "Open"
}
