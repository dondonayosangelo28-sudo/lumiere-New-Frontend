import { useEffect, useState, type ReactNode } from "react"
import { CheckCircle2, Clock, Info, XCircle } from "lucide-react"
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
export type PersonalAttendanceItem = {
  key: string
  status: PersonalStatus
  detail?: string
  title?: string
  meta?: string
}

export function TodaySection({
  groups,
  personalStatuses,
  personalAttendanceItems,
  attendanceRows = [],
  hasScheduledAssignments = false,
}: {
  groups: TodayGroup[]
  personalStatuses: PersonalStatus[]
  personalAttendanceItems?: PersonalAttendanceItem[]
  attendanceRows?: TodayRow[]
  hasScheduledAssignments?: boolean
}) {
  const [selectedAttendance, setSelectedAttendance] = useState<PersonalAttendanceItem | null>(null)

  useEffect(() => {
    if (!selectedAttendance) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedAttendance(null)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [selectedAttendance])

  const attendanceItems: PersonalAttendanceItem[] =
    personalAttendanceItems && personalAttendanceItems.length > 0
      ? personalAttendanceItems
      : personalStatuses.map((status, index) => ({
          key: `personal-${index}`,
          status,
          detail: `Record ${index + 1}`,
        }))

  const presentCount = attendanceItems.filter((item) => item.status === "Present").length
  const absentCount = attendanceItems.filter((item) => item.status === "Absent").length
  const pendingCount = attendanceItems.length - presentCount - absentCount
  const summaryParts = [
    presentCount > 0 ? `${presentCount} Present` : null,
    absentCount > 0 ? `${absentCount} Absent` : null,
    pendingCount > 0 ? `${pendingCount} Pending` : null,
  ].filter(Boolean)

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
                showLock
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
      {attendanceItems.length > 0 && (
        <div className="today-attendance-personal">
          <div className="today-section-header">
            <span className="eyebrow">YOUR ATTENDANCE</span>
            {summaryParts.length > 0 && (
              <span className="today-section-helper">{summaryParts.join(" · ")}</span>
            )}
          </div>
          <div className="flat-card">
            {attendanceItems.map((item) => {
              const tone =
                item.status === "Present"
                  ? "present"
                  : item.status === "Absent"
                    ? "absent"
                    : "pending"
              return (
                <button
                  type="button"
                  className="flat-row work-row att-row"
                  key={item.key}
                  onClick={() => setSelectedAttendance(item)}
                >
                  <span className={`flat-icon att-icon is-${tone}`} aria-hidden="true">
                    {tone === "present" ? (
                      <CheckCircle2 size={17} />
                    ) : tone === "absent" ? (
                      <XCircle size={17} />
                    ) : (
                      <Clock size={17} />
                    )}
                  </span>
                  <span className="flat-row-main">
                    <b>Your attendance</b>
                    {item.detail && <small>{item.detail}</small>}
                  </span>
                  <span className={`att-status-pill is-${tone}`}>{item.status}</span>
                </button>
              )
            })}
          </div>
          <p className="att-caption">Attendance is taken by your team lead.</p>
        </div>
      )}
      {selectedAttendance && (
        <div
          className="att-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="att-sheet-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedAttendance(null)
          }}
        >
          <div className="att-sheet-panel">
            <div className="att-sheet-grabber" aria-hidden="true" />
            <div className="att-sheet-header">
              <h3 className="att-sheet-title" id="att-sheet-title">
                Attendance record
              </h3>
              <button
                type="button"
                className="att-sheet-done-btn"
                onClick={() => setSelectedAttendance(null)}
              >
                Done
              </button>
            </div>
            <div className="att-sheet-detail-box">
              <div className="att-sheet-detail-copy">
                <h4 className="att-sheet-record-title">
                  {selectedAttendance.title || selectedAttendance.detail || "Your attendance"}
                </h4>
                {selectedAttendance.meta && (
                  <span className="att-sheet-record-meta">{selectedAttendance.meta}</span>
                )}
              </div>
              <span
                className={`att-status-pill is-${
                  selectedAttendance.status === "Present"
                    ? "present"
                    : selectedAttendance.status === "Absent"
                      ? "absent"
                      : "pending"
                }`}
              >
                {selectedAttendance.status === "Present" ? (
                  <CheckCircle2 size={13} strokeWidth={2.2} aria-hidden="true" />
                ) : selectedAttendance.status === "Absent" ? (
                  <XCircle size={13} strokeWidth={2.2} aria-hidden="true" />
                ) : (
                  <Clock size={13} strokeWidth={2} aria-hidden="true" />
                )}
                {selectedAttendance.status}
              </span>
            </div>
            <div className="att-sheet-note">
              <Info size={15} strokeWidth={1.8} aria-hidden="true" />
              <span>
                {selectedAttendance.status === "Present"
                  ? "Marked by your team lead."
                  : selectedAttendance.status === "Absent"
                    ? "Marked absent by your team lead."
                    : "Pending team lead."}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
