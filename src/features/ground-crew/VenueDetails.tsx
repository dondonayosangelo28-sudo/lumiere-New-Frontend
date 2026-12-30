import { ChevronDown, MapPin } from "lucide-react"

export default function VenueDetails({ venue, address }: { venue: string; address: string }) {
  const label = (
    <>
      <MapPin size={16} className="shrink-0 text-muted-foreground" aria-hidden />
      <span className="assignment-venue">{venue}</span>
    </>
  )
  if (!address) return <div className="flex items-center gap-2">{label}</div>
  return (
    <details className="group min-w-0 flex-1">
      <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
        {label}
        <ChevronDown size={14} className="shrink-0 text-muted-foreground group-open:rotate-180" aria-hidden />
      </summary>
      <div className="mt-1 pl-6 text-[11px] leading-4 text-muted-foreground">{address}</div>
    </details>
  )
}
