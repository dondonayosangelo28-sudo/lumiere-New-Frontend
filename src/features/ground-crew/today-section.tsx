import type { ReactNode } from "react"
import { WorkRow, type RowTone } from "./work-row"
import type { EventData } from "./events"

export type TodayRow = {
  key: string
  icon: ReactNode
  title: string
  detail: string
  status: string
  tone: RowTone
  done: boolean
  disabled?: boolean
  onOpen?: () => void
}
export type TodayGroup = { key: string; event: EventData; rows: TodayRow[] }
export type PersonalStatus = "Present" | "Absent" | "No report" | "Not yet taken"

export function TodaySection({
  groups,
  personalStatuses,
  attendanceRows = [],
  hasScheduledAssignments = false,
}: {
  groups: TodayGroup[]
  personalStatuses: PersonalStatus[]
  attendanceRows?: TodayRow[]
  hasScheduledAssignments?: boolean
}) {
  return (
    <section className="today-section" aria-labelledby="today-heading">
      <div className="eyebrow" id="today-heading">
        TODAY
      </div>
      {attendanceRows.length > 0 && (
        <div className="flat-card today-attendance-card">
          {attendanceRows.map((row) => (
            <WorkRow
              key={row.key}
              icon={row.icon}
              title={row.title}
              detail={row.detail}
              status={row.status}
              tone={row.tone}
              disabled={row.disabled}
              onOpen={row.onOpen}
            />
          ))}
        </div>
      )}
      {groups.length === 0 && attendanceRows.length === 0 && !hasScheduledAssignments && (
        <p className="today-empty">Nothing assigned today.</p>
      )}
      {groups.map((group) => (
        <div className="today-group" key={group.key}>
          <div className="today-event">
            <div className="eyebrow">{group.event.type}</div>
            <h3>{group.event.name}</h3>
          </div>
          <div className="flat-card">
            {group.rows.map((row) => (
              <WorkRow
                key={row.key}
                icon={row.icon}
                title={row.title}
                detail={row.detail}
                status={row.status}
                tone={row.tone}
                disabled={row.disabled}
                onOpen={row.onOpen}
              />
            ))}
          </div>
        </div>
      ))}
      {personalStatuses.map((status, index) => (
        <p className="attendance-personal-status" key={`personal-${index}`}>
          <span>Your attendance</span>
          <b
            className={
              status === "Present"
                ? "is-present"
                : status === "Absent"
                  ? "is-absent"
                  : ""
            }
          >
            {status}
          </b>
        </p>
      ))}
    </section>
  )
}
