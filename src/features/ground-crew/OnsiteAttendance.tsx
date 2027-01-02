import { useEffect, useRef, useState } from "react"
import { CalendarDays, Check, ChevronLeft, CircleCheck, X } from "lucide-react"
import { formatShortDateKey } from "./ground-crew-model"
import { lockModalScroll } from "./modal-scroll"
import type { Attendance } from "./workspace"
import "./onsite-attendance.css"

type Member = Attendance["members"][number] & { present?: boolean }
type Props = {
  row: Attendance
  members: Member[]
  onBack: () => void
  onMark: (changes: Record<string, boolean | null>) => void
  onSubmit: () => Promise<boolean>
}

function editable(member: Member) {
  return (
    !member.log ||
    (member.log.status === "Sent back" && !member.log.enteredByManager)
  )
}

function Tally({ present, absent }: Record<"present" | "absent", number>) {
  return (
    <>
      <span className={present ? "count-present has-value" : "count-present"}>
        {present} Present
      </span>
      <span aria-hidden="true">·</span>
      <span className={absent ? "count-absent has-value" : "count-absent"}>
        {absent} Absent
      </span>
    </>
  )
}

export default function OnsiteAttendance({
  row,
  members,
  onBack,
  onMark,
  onSubmit,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const total = members.length
  const present = members.filter((m) => m.present === true).length
  const absent = members.filter((m) => m.present === false).length
  const marked = present + absent
  const eventLabel = formatShortDateKey(row.day) + " · " + row.title
  const submitted = Math.max(
    0,
    ...members.map((m) => Date.parse(m.log?.submittedAt ?? "") || 0),
  )
  const locked = !row.lead || row.done || saving
  const canSubmit =
    !locked && total > 0 && marked === total && members.some(editable)
  const showSheet = confirming && !row.done && row.lead

  useEffect(() => {
    const node = dialog.current
    if (!showSheet || !node) return
    node.showModal()
    const unlock = lockModalScroll()
    return () => {
      node.close()
      unlock()
    }
  }, [showSheet])

  async function confirm() {
    if (!canSubmit) return
    setSaving(true)
    try {
      if (await onSubmit()) setConfirming(false)
      else
        setError(
          "Could not submit attendance. Review the roster and try again.",
        )
    } catch {
      setError("Could not submit attendance. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="gc-onsite">
      <nav className="ios-navbar" aria-label="Back navigation">
        <button type="button" className="ios-back-btn" onClick={onBack}>
          <ChevronLeft size={20} strokeWidth={2.4} aria-hidden="true" /> Back
        </button>
      </nav>
      <div className="screen-header">
        <div className="header-top-row">
          <span className="eyebrow">Attendance</span>
          {row.lead && (
            <span className="helper-note">Attendance is managed by you.</span>
          )}
        </div>
        <h1 className="screen-title">{row.group} attendance</h1>
        <div className="screen-subtitle">
          <CalendarDays
            size={14}
            strokeWidth={1.8}
            className="shrink-0"
            aria-hidden="true"
          />
          {eventLabel}
        </div>
      </div>
      {row.done && (
        <div className="submitted-banner is-visible" role="status">
          <div className="submitted-banner-msg">
            <CircleCheck size={16} strokeWidth={2.2} aria-hidden="true" />
            <span>Attendance submitted — Locked for warehouse review</span>
          </div>
          {submitted > 0 && (
            <div className="submitted-banner-meta">
              Submitted{" "}
              {new Date(submitted).toLocaleTimeString("en-US", {
                timeZone: "Asia/Manila",
                hour: "numeric",
                minute: "2-digit",
              })}
            </div>
          )}
        </div>
      )}
      {row.reason && (
        <p className="attendance-return" role="status">
          <b>Sent back by Warehouse Operations</b> {row.reason}
        </p>
      )}
      <div className="roster-toolbar">
        <span className="roster-label">{row.group} roster · {total} crew</span>
        {!locked && members.some((m) => editable(m) && !m.present) && (
          <button
            type="button"
            className="mark-all-btn"
            onClick={() =>
              onMark(
                Object.fromEntries(
                  members
                    .filter(editable)
                    .map((m) => [m.crewAccountId ?? m.crewEmail, true]),
                ),
              )
            }
          >
            Mark all present
          </button>
        )}
      </div>
      <section className="roster-card" aria-label={`${row.group} crew roster`}>
        {members.map((m) => {
          const id = m.crewAccountId ?? m.crewEmail
          return (
            <div key={id} className="roster-row">
              <div className="member-identity">
                <span className="avatar-circle" aria-hidden="true">
                  {m.crewName
                    .trim()
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((p) => p[0])
                    .join("")
                    .toUpperCase()}
                </span>
                <span className="member-name" title={m.crewName}>
                  {m.crewName}
                </span>
              </div>
              {m.log?.attendance === "Partial" && !editable(m) ? (
                <span className="helper-note">Partial</span>
              ) : (
                <div
                  className="seg-control"
                  role="group"
                  aria-label={m.crewName + " attendance"}
                >
                  {[false, true].map((value) => {
                    const selected = m.present === value
                    const Icon = value ? Check : X
                    return (
                      <button
                        key={String(value)}
                        type="button"
                        aria-pressed={selected}
                        className={
                          "seg-btn" +
                          (selected
                            ? value
                              ? " is-present"
                              : " is-absent"
                            : "")
                        }
                        disabled={locked || !editable(m)}
                        onClick={() =>
                          onMark({ [id]: selected ? null : value })
                        }
                      >
                        {selected && (
                          <Icon
                            size={14}
                            strokeWidth={2.4}
                            aria-hidden="true"
                          />
                        )}
                        {value ? "Present" : "Absent"}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </section>
      <div className="summary-block" aria-live="polite">
        <div className="progress-track" aria-hidden="true">
          <div
            className="progress-fill"
            style={{ width: (total ? (marked / total) * 100 : 0) + "%" }}
          />
        </div>
        <div className="summary-row">
          <span className="summary-marked">
            {marked} of {total} marked
          </span>
          <span className="summary-tally">
            <Tally present={present} absent={absent} />
          </span>
        </div>
      </div>
      <button
        type="button"
        className="submit-btn"
        disabled={!canSubmit}
        onClick={() => {
          setError("")
          setConfirming(true)
        }}
      >
        {row.done ? "Attendance submitted" : "Submit attendance"}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="onsite-confirm-title"
        onCancel={(e) => {
          e.preventDefault()
          if (!saving) setConfirming(false)
        }}
        onClick={(e) => {
          if (!saving && e.target === e.currentTarget) setConfirming(false)
        }}
      >
        <div className="sheet-panel">
          <div className="sheet-grabber" aria-hidden="true" />
          <h2 className="sheet-title" id="onsite-confirm-title">
            Submit onsite attendance?
          </h2>
          <div className="sheet-summary">
            <span className="sheet-event">{eventLabel}</span>
            <div className="sheet-counts">
              <Tally present={present} absent={absent} />
            </div>
          </div>
          <p className="sheet-note">
            Once submitted, this roster is locked for warehouse review.
          </p>
          {error && (
            <p role="alert" className="text-sm text-red-500">
              {error}
            </p>
          )}
          <div className="sheet-actions">
            <button
              type="button"
              className="submit-btn"
              disabled={!canSubmit}
              onClick={confirm}
            >
              {saving ? "Submitting…" : "Confirm & submit"}
            </button>
            <button
              type="button"
              className="sheet-btn-secondary"
              disabled={saving}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      </dialog>
    </section>
  )
}
