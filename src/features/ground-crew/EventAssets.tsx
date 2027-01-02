import { ChevronDown } from "lucide-react"
import type { CrewEntry } from "./workspace"

export default function EventAssets({ entry }: { entry: CrewEntry }) {
  if (!entry.items.length) return null
  return (
    <details className="record-details">
      <summary>
        Event assets ({entry.items.length})
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      {entry.items.map((item) => (
        <div key={item.lineId} className="record-asset">
          <span>{item.name}</span>
          <span>{item.label.slice(item.name.length).trim()}</span>
        </div>
      ))}
    </details>
  )
}
