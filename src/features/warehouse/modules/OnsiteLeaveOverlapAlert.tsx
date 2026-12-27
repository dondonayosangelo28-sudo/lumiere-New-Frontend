import { AlertTriangle } from "lucide-react"
import type { ConfirmedOnsiteLeaveOverlap } from "./crewSchedulingUtils"

export default function OnsiteLeaveOverlapAlert({
  overlaps,
  onReassign,
}: {
  overlaps: ReadonlyArray<ConfirmedOnsiteLeaveOverlap>
  onReassign?: () => void
}) {
  if (overlaps.length === 0) return null

  return (
    <div
      role="alert"
      data-testid="onsite-leave-overlap-warning"
      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 not-dark:text-amber-900"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <AlertTriangle
          size={16}
          className="mt-0.5 shrink-0 text-amber-400 not-dark:text-amber-700"
          aria-hidden="true"
        />
        <div className="min-w-0 space-y-1">
          <p className="font-semibold text-amber-300 not-dark:text-amber-900">
            Approved leave overlaps confirmed onsite assignment
          </p>
          <p className="text-[11px] opacity-90">
            Leave remains approved and the roster assignment stays intact. Reassign affected crew manually in Crew &amp; Scheduling.
          </p>
          <ul className="list-disc space-y-0.5 pl-4 pt-0.5">
            {overlaps.map((item) => (
              <li key={`${item.crewEmail}-${item.roleLabel}`}>
                <span className="font-semibold">{item.crewName}</span>
                {` (${item.roleLabel}) — ${item.affectedDatesLabel} (Asia/Manila)`}
              </li>
            ))}
          </ul>
        </div>
      </div>
      {onReassign && (
        <button
          type="button"
          onClick={onReassign}
          className="shrink-0 rounded-md border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/25 not-dark:text-amber-900"
        >
          Reassign in Crew &amp; Scheduling
        </button>
      )}
    </div>
  )
}
