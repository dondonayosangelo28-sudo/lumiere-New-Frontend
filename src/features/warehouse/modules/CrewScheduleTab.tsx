import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Popover } from "@base-ui/react/popover"
import {
  ArrowRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  CornerUpLeft,
  Search,
  SquareDashed,
  X,
} from "lucide-react"
import Drawer from "../../../components/overlay/Drawer"
import {
  useCloseOnOverlay,
  useOverlayContainer,
} from "../../../components/overlay/OverlayLayer"
import { fmtDateTime } from "../../../auth/manilaTime"
import { Badge, Button, Card, Input, cx } from "../../../components/ui/ui"
import { textareaCls } from "../../event-manager/shared"
import {
  enterAttendanceAsManager,
  sendBackAttendanceReport,
  type CrewAccountRef,
  type OperationsStoreState,
  type OpsActor,
} from "../../../operations/store"
import { notifyMutationResult, useNotify } from "../warehouse-shared"
import {
  buildCrewScheduleIndex,
  buildScheduleDayColumns,
  formatManilaMonthDay,
  formatManilaShortDate,
  getIndexedScheduleCellData,
  getInitials,
  getManilaTodayKey,
  getValidApprovedLeaves,
  shiftManilaDateKey,
  type DayScheduleCellData,
  type ScheduleCellState,
  type ScheduleDayColumnMeta,
} from "./crewSchedulingUtils"

type ViewMode = "week" | "month"

function getWeekStartMonday(dateKey: string): string {
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  const day = d.getUTCDay() // 0=Sun..6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day
  return shiftManilaDateKey(dateKey, diffToMonday)
}

function getMonthRangeDays(anchorDateKey: string): string[] {
  const year = Number(anchorDateKey.slice(0, 4))
  const month = Number(anchorDateKey.slice(5, 7)) - 1
  const count = new Date(Date.UTC(year, month + 1, 0, 12)).getUTCDate()
  return Array.from({ length: count }, (_, idx) => {
    const day = String(idx + 1).padStart(2, "0")
    return `${anchorDateKey.slice(0, 7)}-${day}`
  })
}

function getWeekdayLabel(dateKey: string, narrow: boolean): string {
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    weekday: narrow ? "narrow" : "short",
  })
    .format(d)
    .toUpperCase()
}

function isManilaWeekend(dateKey: string): boolean {
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  const dow = d.getUTCDay()
  return dow === 0 || dow === 6
}

function renderCellGlyph(state: ScheduleCellState, hasSentBack = false) {
  switch (state) {
    case "present":
      return (
        <span className="inline-flex items-center gap-0.5">
          <Check size={14} className="text-emerald-500" aria-label="Present" />
          {hasSentBack && (
            <CornerUpLeft
              size={11}
              className="text-rose-400"
              aria-label="Sent back for correction"
            />
          )}
        </span>
      )
    case "partial":
      return (
        <span className="inline-flex items-center gap-0.5">
          <Clock3 size={13} className="text-amber-500" aria-label="Partial" />
          {hasSentBack && (
            <CornerUpLeft
              size={11}
              className="text-rose-400"
              aria-label="Sent back for correction"
            />
          )}
        </span>
      )
    case "absent":
      return (
        <span className="inline-flex items-center gap-0.5">
          <X size={14} className="text-rose-500" aria-label="Absent" />
          {hasSentBack && (
            <CornerUpLeft
              size={11}
              className="text-rose-400"
              aria-label="Sent back for correction"
            />
          )}
        </span>
      )
    case "no-report":
      return (
        <SquareDashed
          size={14}
          className="text-muted-foreground"
          aria-label="No report"
        />
      )
    case "assigned":
      return (
        <span
          className="h-1.5 w-6 rounded-full bg-foreground/30"
          aria-label="Assigned"
        />
      )
    case "leave":
      return (
        <span
          className="h-2 w-2 rounded-full bg-amber-400"
          aria-label="On leave"
        />
      )
    default:
      return <span className="text-[11px] text-muted-foreground/70">Off</span>
  }
}

function formatManilaPickerDate(dateKey: string): string {
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "2-digit",
    year: "numeric",
  }).format(d)
}

function formatManilaMonthYear(year: number, monthIndex: number): string {
  const d = new Date(Date.UTC(year, monthIndex, 1, 12))
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    month: "long",
    year: "numeric",
  }).format(d)
}

type MonthTuple = {
  year: number
  month: number
}

function shiftMonthTuple(view: MonthTuple, delta: number): MonthTuple {
  const d = new Date(Date.UTC(view.year, view.month + delta, 1, 12))
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() }
}

function getMonthCalendarCells(year: number, month: number): (string | null)[] {
  const firstDow = new Date(Date.UTC(year, month, 1, 12)).getUTCDay()
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0, 12)).getUTCDate()
  const prefix = `${year}-${String(month + 1).padStart(2, "0")}`
  return [
    ...Array<null>(firstDow).fill(null),
    ...Array.from(
      { length: daysInMonth },
      (_, idx) => `${prefix}-${String(idx + 1).padStart(2, "0")}`,
    ),
  ]
}

type CrewMemberOption = {
  id?: string
  email: string
  name: string
}

const OFF_FALLBACK_CELL: DayScheduleCellData = {
  state: "off",
  tasks: [],
  logs: [],
}

const CrewScheduleGrid = memo(function CrewScheduleGrid({
  viewMode,
  dayColumns,
  filteredCrew,
  cellMatrix,
  todayKey,
  onSelectCell,
}: {
  viewMode: ViewMode
  dayColumns: ReadonlyArray<ScheduleDayColumnMeta>
  filteredCrew: ReadonlyArray<CrewMemberOption>
  cellMatrix: Map<string, DayScheduleCellData>
  todayKey: string
  onSelectCell: (
    crewEmail: string,
    crewName: string,
    dateKey: string,
    crewAccountId?: string,
  ) => void
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[680px] border-collapse text-left">
        <thead>
          <tr className="border-b border-line bg-elev/30 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            <th className="sticky left-0 z-30 w-[172px] min-w-[172px] max-w-[172px] border-r border-line/60 bg-card px-4 py-2.5 sm:w-[220px] sm:min-w-[220px] sm:max-w-[220px] dark:bg-[#141414]">
              Crew
            </th>
            {dayColumns.map((col) => (
              <th
                key={col.dateKey}
                className={cx(
                  viewMode === "month" ? "min-w-[44px]" : "min-w-[68px]",
                  "px-2 py-2.5 text-center",
                  col.isToday
                    ? "bg-amber-500/10 text-foreground"
                    : col.isWeekend && "bg-fg/[0.02]",
                )}
              >
                <div>{col.weekdayLabel}</div>
                <div className="mt-0.5 text-xs font-semibold tabular-nums">
                  {col.dayNumber}
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {filteredCrew.length === 0 ? (
            <tr>
              <td
                colSpan={dayColumns.length + 1}
                className="px-4 py-8 text-center text-sm text-muted-foreground"
              >
                No crew members match your search.
              </td>
            </tr>
          ) : (
            filteredCrew.map((person) => {
              const emailLower = person.email.toLowerCase()
              return (
                <tr key={person.email} className="hover:bg-elev/20">
                  <td className="sticky left-0 z-20 w-[172px] min-w-[172px] max-w-[172px] border-r border-line/60 bg-card px-2 py-1.5 sm:w-[220px] sm:min-w-[220px] sm:max-w-[220px] dark:bg-[#0e0e0e]">
                    <button
                      type="button"
                      onClick={() =>
                        onSelectCell(
                          person.email,
                          person.name,
                          todayKey,
                          person.id,
                        )
                      }
                      aria-label={`Open ${person.name} for today`}
                      className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1 text-left transition-colors hover:bg-elev focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-elev text-[11px] font-semibold text-foreground">
                        {getInitials(person.name)}
                      </span>
                      <span
                        title={person.name}
                        className="truncate text-sm font-medium text-foreground"
                      >
                        {person.name}
                      </span>
                    </button>
                  </td>
                  {dayColumns.map((col) => {
                    const cell =
                      cellMatrix.get(`${emailLower}::${col.dateKey}`) ??
                      OFF_FALLBACK_CELL
                    const hasSentBack = cell.logs.some(
                      (l) => l.status === "Sent back",
                    )
                    return (
                      <td
                        key={col.dateKey}
                        className={cx(
                          "p-1 text-center",
                          col.isToday
                            ? "bg-amber-500/10"
                            : col.isWeekend && "bg-fg/[0.015]",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            onSelectCell(
                              person.email,
                              person.name,
                              col.dateKey,
                              person.id,
                            )
                          }
                          title={
                            hasSentBack ? "Sent back for correction" : undefined
                          }
                          aria-label={`${person.name}, ${col.shortDateLabel}, ${cell.state}${hasSentBack ? ", Sent back for correction" : ""}`}
                          className="grid h-10 w-full place-items-center rounded-md transition-colors hover:bg-elev focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        >
                          {renderCellGlyph(cell.state, hasSentBack)}
                        </button>
                      </td>
                    )
                  })}
                </tr>
              )
            })
          )}
        </tbody>
      </table>
    </div>
  )
})

export default function CrewScheduleTab({
  state,
  availableCrew,
  actor,
}: {
  state: OperationsStoreState
  availableCrew: ReadonlyArray<CrewMemberOption>
  actor?: OpsActor
}) {
  const notify = useNotify()
  const todayKey = getManilaTodayKey()
  const [viewMode, setViewMode] = useState<ViewMode>("week")
  const [anchorDate, setAnchorDate] = useState(todayKey)
  const [search, setSearch] = useState("")
  const [selectedCell, setSelectedCell] = useState<{
    crewAccountId?: string
    crewEmail: string
    crewName: string
    dateKey: string
  } | null>(null)
  const [sendBackTargetId, setSendBackTargetId] = useState<string | null>(null)
  const [sendBackReason, setSendBackReason] = useState("")
  const [sendBackAttempted, setSendBackAttempted] = useState(false)
  const [managerAttendance, setManagerAttendance] = useState<
    "Present" | "Absent" | ""
  >("")
  const [managerReason, setManagerReason] = useState("")
  const [managerAttempted, setManagerAttempted] = useState(false)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [calendarView, setCalendarView] = useState(() => ({
    year: Number(todayKey.slice(0, 4)),
    month: Number(todayKey.slice(5, 7)) - 1,
  }))
  const [focusedDate, setFocusedDate] = useState(todayKey)
  const calendarPopupRef = useRef<HTMLDivElement>(null)
  const overlayContainer = useOverlayContainer()
  useCloseOnOverlay(() => setCalendarOpen(false))

  const crewRefs = useMemo<CrewAccountRef[]>(
    () =>
      availableCrew
        .filter((c): c is { id: string; email: string; name: string } =>
          Boolean(c.id),
        )
        .map((c) => ({ id: c.id, email: c.email, name: c.name })),
    [availableCrew],
  )

  const approvedLeaves = useMemo(
    () =>
      getValidApprovedLeaves(
        state.leaveLetters,
        crewRefs.length > 0 ? crewRefs : undefined,
      ),
    [crewRefs, state.leaveLetters],
  )

  const scheduleIndex = useMemo(
    () => buildCrewScheduleIndex(state, approvedLeaves),
    [approvedLeaves, state],
  )

  const visibleDays = useMemo(() => {
    if (viewMode === "week") {
      const start = getWeekStartMonday(anchorDate)
      return Array.from({ length: 7 }, (_, i) => shiftManilaDateKey(start, i))
    }
    return getMonthRangeDays(anchorDate)
  }, [anchorDate, viewMode])

  const dayColumns = useMemo(
    () => buildScheduleDayColumns(visibleDays, todayKey, viewMode === "month"),
    [todayKey, viewMode, visibleDays],
  )

  const rangeLabel = useMemo(() => {
    if (visibleDays.length === 0) return ""
    if (viewMode === "week") {
      return `${formatManilaMonthDay(visibleDays[0])} – ${formatManilaShortDate(visibleDays[visibleDays.length - 1])}`
    }
    const d = new Date(`${anchorDate}T12:00:00+08:00`)
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      month: "long",
      year: "numeric",
    }).format(d)
  }, [anchorDate, viewMode, visibleDays])

  const filteredCrew = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return availableCrew
    return availableCrew.filter(
      (c) =>
        c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q),
    )
  }, [availableCrew, search])

  const cellMatrix = useMemo(() => {
    const matrix = new Map<string, DayScheduleCellData>()
    for (const person of filteredCrew) {
      const emailLower = person.email.toLowerCase()
      for (const col of dayColumns) {
        matrix.set(
          `${emailLower}::${col.dateKey}`,
          getIndexedScheduleCellData(
            scheduleIndex,
            person.email,
            col.dateKey,
            todayKey,
            person.id,
          ),
        )
      }
    }
    return matrix
  }, [dayColumns, filteredCrew, scheduleIndex, todayKey])

  const todaySummary = useMemo(() => {
    let assigned = 0
    let present = 0
    let absent = 0
    let noReport = 0
    let leave = 0
    let off = 0
    for (const person of availableCrew) {
      const data = getIndexedScheduleCellData(
        scheduleIndex,
        person.email,
        todayKey,
        todayKey,
        person.id,
      )
      if (data.state === "assigned") assigned++
      else if (data.state === "present" || data.state === "partial") present++
      else if (data.state === "absent") absent++
      else if (data.state === "no-report") noReport++
      else if (data.state === "leave") leave++
      else off++
    }
    return { assigned, present, absent, noReport, leave, off }
  }, [availableCrew, scheduleIndex, todayKey])

  const handleSelectCell = useCallback(
    (
      crewEmail: string,
      crewName: string,
      dateKey: string,
      crewAccountId?: string,
    ) => {
      setSelectedCell({ crewAccountId, crewEmail, crewName, dateKey })
      setSendBackTargetId(null)
      setSendBackReason("")
      setSendBackAttempted(false)
      setManagerAttendance("")
      setManagerReason("")
      setManagerAttempted(false)
    },
    [],
  )

  const periodStart = visibleDays[0] ?? anchorDate
  const periodEnd = visibleDays[visibleDays.length - 1] ?? anchorDate
  const nextCalendarView = shiftMonthTuple(calendarView, 1)

  const syncCalendarToPeriod = (targetDate: string) => {
    const baseKey = visibleDays[0] ?? targetDate
    setCalendarView({
      year: Number(baseKey.slice(0, 4)),
      month: Number(baseKey.slice(5, 7)) - 1,
    })
    setFocusedDate(targetDate)
  }

  const moveFocusedDate = (nextKey: string) => {
    setFocusedDate(nextKey)
    const y = Number(nextKey.slice(0, 4))
    const m = Number(nextKey.slice(5, 7)) - 1
    const inLeft = y === calendarView.year && m === calendarView.month
    const inRight = y === nextCalendarView.year && m === nextCalendarView.month
    if (!inLeft && !inRight) {
      setCalendarView({ year: y, month: m })
    }
  }

  useEffect(() => {
    if (!calendarOpen) return
    calendarPopupRef.current
      ?.querySelector<HTMLButtonElement>(`[data-cal-date="${focusedDate}"]`)
      ?.focus()
  }, [calendarOpen, focusedDate])

  const onCalendarGridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    let nextKey: string | undefined
    if (e.key === "ArrowRight") {
      nextKey = shiftManilaDateKey(focusedDate, 1)
    } else if (e.key === "ArrowLeft") {
      nextKey = shiftManilaDateKey(focusedDate, -1)
    } else if (e.key === "ArrowDown") {
      nextKey = shiftManilaDateKey(focusedDate, 7)
    } else if (e.key === "ArrowUp") {
      nextKey = shiftManilaDateKey(focusedDate, -7)
    } else if (e.key === "Home") {
      const d = new Date(`${focusedDate}T12:00:00+08:00`)
      nextKey = shiftManilaDateKey(focusedDate, -d.getUTCDay())
    } else if (e.key === "End") {
      const d = new Date(`${focusedDate}T12:00:00+08:00`)
      nextKey = shiftManilaDateKey(focusedDate, 6 - d.getUTCDay())
    } else if (e.key === "PageUp" || e.key === "PageDown") {
      const deltaMonths = (e.key === "PageUp" ? -1 : 1) * (e.shiftKey ? 12 : 1)
      const y = Number(focusedDate.slice(0, 4))
      const m = Number(focusedDate.slice(5, 7)) - 1 + deltaMonths
      const day = Number(focusedDate.slice(8, 10))
      const maxDay = new Date(Date.UTC(y, m + 1, 0, 12)).getUTCDate()
      const d = new Date(Date.UTC(y, m, Math.min(day, maxDay), 12))
      nextKey = d.toISOString().slice(0, 10)
    }
    if (!nextKey) return
    e.preventDefault()
    moveFocusedDate(nextKey)
  }

  const stepPeriod = (delta: number) => {
    if (viewMode === "week") {
      setAnchorDate((prev) => shiftManilaDateKey(prev, delta * 7))
    } else {
      const year = Number(anchorDate.slice(0, 4))
      const month = Number(anchorDate.slice(5, 7)) - 1 + delta
      const d = new Date(Date.UTC(year, month, 1, 12))
      setAnchorDate(d.toISOString().slice(0, 10))
    }
  }

  const activeCellData = useMemo(() => {
    if (!selectedCell) return null
    const matchedCrew = selectedCell.crewAccountId
      ? availableCrew.find((c) => c.id === selectedCell.crewAccountId)
      : availableCrew.find(
          (c) => c.email.toLowerCase() === selectedCell.crewEmail.toLowerCase(),
        )
    if (
      !selectedCell.crewAccountId ||
      matchedCrew?.email.toLowerCase() === selectedCell.crewEmail.toLowerCase()
    ) {
      const cached = cellMatrix.get(
        `${selectedCell.crewEmail.toLowerCase()}::${selectedCell.dateKey}`,
      )
      if (cached) return cached
    }
    return getIndexedScheduleCellData(
      scheduleIndex,
      selectedCell.crewEmail,
      selectedCell.dateKey,
      todayKey,
      selectedCell.crewAccountId ?? matchedCrew?.id,
    )
  }, [availableCrew, cellMatrix, scheduleIndex, selectedCell, todayKey])

  const canManageAttendance = actor?.role === "Warehouse Operations Manager"
  const sendBackReasonError =
    sendBackReason.trim().length < 3
      ? "Enter a short reason (at least 3 characters)."
      : ""
  const managerReasonError =
    managerReason.trim().length < 3
      ? "Enter a short reason (at least 3 characters)."
      : ""

  const handleSendBackSubmit = async (reportId: string) => {
    if (!actor) return
    setSendBackAttempted(true)
    if (sendBackReasonError) return
    const res = await sendBackAttendanceReport(actor, {
      reportId,
      reason: sendBackReason,
    })
    notifyMutationResult(
      notify,
      res,
      "Sent attendance report back for correction.",
    )
    if (res.ok) {
      setSendBackTargetId(null)
      setSendBackReason("")
      setSendBackAttempted(false)
    }
  }

  const handleManagerEntrySubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!actor || !selectedCell || !activeCellData) return
    setManagerAttempted(true)
    if (!managerAttendance || managerReasonError) return
    const primaryTask = activeCellData.tasks[0]
    if (!primaryTask) return
    const matchedCrew = selectedCell.crewAccountId
      ? availableCrew.find((c) => c.id === selectedCell.crewAccountId)
      : availableCrew.find(
          (c) => c.email.toLowerCase() === selectedCell.crewEmail.toLowerCase(),
        )
    const res = await enterAttendanceAsManager(actor, {
      eventId: primaryTask.eventId,
      jobId: primaryTask.kind === "production" ? primaryTask.jobId : undefined,
      crewAccountId: selectedCell.crewAccountId ?? matchedCrew?.id,
      crewEmail: selectedCell.crewEmail,
      crewName: selectedCell.crewName,
      manilaDate: selectedCell.dateKey,
      attendance: managerAttendance,
      reason: managerReason,
      plannedHours: primaryTask.shift?.plannedProductiveHours,
      todayKey,
    })
    notifyMutationResult(
      notify,
      res,
      `Entered ${managerAttendance.toLowerCase()} attendance for ${selectedCell.crewName}.`,
    )
    if (res.ok) {
      setManagerAttendance("")
      setManagerReason("")
      setManagerAttempted(false)
    }
  }

  return (
    <div className="dashboard-surfaces space-y-4">
      <Card className="overflow-hidden">
        {/* Toolbar, Legend & Today Summary */}
        <div className="space-y-3 border-b border-line px-4 pt-4 pb-3.5 sm:px-5">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Schedule range view"
                className="inline-flex h-9 items-center rounded-lg border border-line bg-elev p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={viewMode === "week"}
                  onClick={() => setViewMode("week")}
                  className={cx(
                    "h-full rounded-md px-3 text-xs font-medium transition-colors",
                    viewMode === "week"
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Week
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "month"}
                  onClick={() => setViewMode("month")}
                  className={cx(
                    "h-full rounded-md px-3 text-xs font-medium transition-colors",
                    viewMode === "month"
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Month
                </button>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Previous period"
                  onClick={() => stepPeriod(-1)}
                  className="grid size-9 place-items-center rounded-md border border-line bg-elev text-foreground hover:bg-card"
                >
                  <ChevronLeft size={15} />
                </button>
                <button
                  type="button"
                  aria-label="Next period"
                  onClick={() => stepPeriod(1)}
                  className="grid size-9 place-items-center rounded-md border border-line bg-elev text-foreground hover:bg-card"
                >
                  <ChevronRight size={15} />
                </button>
              </div>

              <Popover.Root
                open={calendarOpen}
                modal={false}
                onOpenChange={(nextOpen) => {
                  if (nextOpen) syncCalendarToPeriod(anchorDate)
                  setCalendarOpen(nextOpen)
                }}
              >
                <Popover.Trigger
                  type="button"
                  aria-label={`Select ${viewMode === "week" ? "week" : "month"
                    } (${rangeLabel})`}
                  className="inline-flex h-9 items-center gap-2 rounded-md border border-line bg-elev px-3 text-xs font-medium text-foreground outline-none transition-colors hover:bg-card focus-visible:ring-2 focus-visible:ring-fg/30"
                >
                  <CalendarDays
                    size={14}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <span>{rangeLabel}</span>
                  <ChevronDown
                    size={14}
                    className={cx(
                      "shrink-0 text-muted-foreground transition-transform",
                      calendarOpen && "rotate-180",
                    )}
                    aria-hidden
                  />
                </Popover.Trigger>
                <Popover.Portal container={overlayContainer}>
                  <Popover.Positioner
                    align="start"
                    sideOffset={6}
                    collisionPadding={8}
                    className="z-[100] max-w-[calc(100vw-16px)]"
                  >
                    <Popover.Popup
                      ref={calendarPopupRef}
                      aria-label={
                        viewMode === "week"
                          ? "Select schedule week"
                          : "Select schedule month"
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault()
                          e.stopPropagation()
                          setCalendarOpen(false)
                        }
                      }}
                      initialFocus={() =>
                        calendarPopupRef.current?.querySelector<HTMLButtonElement>(
                          `[data-cal-date="${focusedDate}"]`,
                        ) ?? calendarPopupRef.current
                      }
                      className="max-h-[var(--available-height)] w-[min(540px,calc(100vw-16px))] overflow-y-auto overflow-hidden rounded-2xl border border-line bg-card text-foreground shadow-2xl outline-none"
                    >
                      <div className="flex items-end gap-3 border-b border-line bg-card p-4">
                        <div className="min-w-0 flex-1">
                          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                            From
                          </p>
                          <div className="flex h-9 items-center rounded-md bg-field px-3 text-[13px] font-semibold text-foreground sm:text-sm">
                            {formatManilaPickerDate(periodStart)}
                          </div>
                        </div>
                        <div
                          className="flex h-9 items-center gap-1 text-muted-foreground"
                          aria-hidden
                        >
                          <span className="h-px w-3 bg-line sm:w-5" />
                          <ArrowRight size={14} />
                          <span className="h-px w-3 bg-line sm:w-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                            To
                          </p>
                          <div className="flex h-9 items-center rounded-md bg-field px-3 text-[13px] font-semibold text-foreground sm:text-sm">
                            {formatManilaPickerDate(periodEnd)}
                          </div>
                        </div>
                      </div>

                      <div
                        role="grid"
                        aria-label="Schedule calendar"
                        onKeyDown={onCalendarGridKeyDown}
                        className="grid grid-cols-1 gap-6 bg-bg p-4 sm:grid-cols-2 sm:gap-8"
                      >
                        {[calendarView, nextCalendarView].map((v, monthIdx) => {
                          const cells = getMonthCalendarCells(v.year, v.month)
                          return (
                            <div key={`${v.year}-${v.month}`}>
                              <div className="mb-3 flex items-center justify-between">
                                {monthIdx === 0 ? (
                                  <button
                                    type="button"
                                    aria-label="Previous month"
                                    onClick={() =>
                                      setCalendarView((prev) =>
                                        shiftMonthTuple(prev, -1),
                                      )
                                    }
                                    className="grid size-7 place-items-center rounded-md text-muted-foreground outline-none hover:bg-elev hover:text-foreground focus-visible:ring-2 focus-visible:ring-fg/30"
                                  >
                                    <ChevronLeft size={16} />
                                  </button>
                                ) : (
                                  <span className="size-7" aria-hidden />
                                )}
                                <span
                                  aria-live="polite"
                                  className="text-sm font-semibold text-foreground"
                                >
                                  {formatManilaMonthYear(v.year, v.month)}
                                </span>
                                {monthIdx === 1 ? (
                                  <button
                                    type="button"
                                    aria-label="Next month"
                                    onClick={() =>
                                      setCalendarView((prev) =>
                                        shiftMonthTuple(prev, 1),
                                      )
                                    }
                                    className="grid size-7 place-items-center rounded-md text-muted-foreground outline-none hover:bg-elev hover:text-foreground focus-visible:ring-2 focus-visible:ring-fg/30"
                                  >
                                    <ChevronRight size={16} />
                                  </button>
                                ) : (
                                  <span className="size-7" aria-hidden />
                                )}
                              </div>

                              <div className="grid grid-cols-7 gap-y-1.5 text-center text-[13px]">
                                {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map(
                                  (d) => (
                                    <span
                                      key={d}
                                      className="pb-1 text-xs text-muted-foreground"
                                    >
                                      {d}
                                    </span>
                                  ),
                                )}
                                {cells.map((ymd, idx) => {
                                  if (!ymd) return <span key={`empty-${idx}`} />
                                  const isEdge =
                                    ymd === periodStart || ymd === periodEnd
                                  const isInRange =
                                    ymd > periodStart && ymd < periodEnd
                                  const isTodayCell = ymd === todayKey
                                  const dayNum = Number(ymd.slice(8, 10))
                                  return (
                                    <button
                                      key={ymd}
                                      type="button"
                                      data-cal-date={ymd}
                                      tabIndex={ymd === focusedDate ? 0 : -1}
                                      aria-label={formatManilaPickerDate(ymd)}
                                      aria-current={
                                        isTodayCell ? "date" : undefined
                                      }
                                      aria-selected={isEdge || isInRange}
                                      onFocus={() => setFocusedDate(ymd)}
                                      onClick={() => {
                                        setAnchorDate(ymd)
                                        setCalendarOpen(false)
                                      }}
                                      className={cx(
                                        "h-8 font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-fg/40",
                                        isEdge
                                          ? "rounded-md bg-invert font-semibold text-invert-fg"
                                          : isInRange
                                            ? isTodayCell
                                              ? "bg-fg/20 font-semibold text-foreground"
                                              : "bg-fg/10 text-foreground"
                                            : isTodayCell
                                              ? "rounded-md font-semibold text-foreground ring-1 ring-inset ring-fg/25 hover:bg-elev"
                                              : "rounded-md text-foreground hover:bg-elev",
                                      )}
                                    >
                                      {dayNum}
                                    </button>
                                  )
                                })}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </Popover.Popup>
                  </Popover.Positioner>
                </Popover.Portal>
              </Popover.Root>

              <Button
                variant="outline"
                className="h-9 px-3 text-xs"
                onClick={() => setAnchorDate(todayKey)}
              >
                Today
              </Button>
            </div>

            <div className="relative w-full sm:w-64">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search people"
                aria-label="Search people"
                className="h-9! pl-9! text-xs!"
              />
            </div>
          </div>

          {/* Legend */}
          <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-4 rounded-full bg-foreground/30" />
              Assigned
            </span>
            <span className="inline-flex items-center gap-1">
              <Check size={13} className="text-emerald-500" />
              Present
            </span>
            <span className="inline-flex items-center gap-1">
              <X size={13} className="text-rose-500" />
              Absent
            </span>
            <span className="inline-flex items-center gap-1">
              <SquareDashed size={13} />
              No report
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              Leave
            </span>
            <span>Off</span>
          </div>

          <div className="rounded-lg border border-line/80 bg-elev/40 px-3 py-2 text-xs text-muted-foreground">
            Today · {todaySummary.assigned} assigned · {todaySummary.present}{" "}
            present · {todaySummary.absent} absent · {todaySummary.noReport} not
            reported · {todaySummary.leave} on leave · {todaySummary.off} off
          </div>
        </div>

        {/* Schedule Grid */}
        <CrewScheduleGrid
          viewMode={viewMode}
          dayColumns={dayColumns}
          filteredCrew={filteredCrew}
          cellMatrix={cellMatrix}
          todayKey={todayKey}
          onSelectCell={handleSelectCell}
        />

        <div className="border-t border-line px-4 py-3 text-xs text-muted-foreground sm:px-5">
          Assignments shown are for active events. Select an assigned day to
          audit attendance.
        </div>
      </Card>

      {/* Day Attendance Drawer */}
      <Drawer
        open={selectedCell !== null}
        collapseSidebar={false}
        onClose={() => setSelectedCell(null)}
        title={selectedCell?.crewName ?? ""}
        subtitle={
          selectedCell
            ? formatManilaShortDate(selectedCell.dateKey, true)
            : undefined
        }
        eyebrow="Crew schedule"
        footer={
          <div className="flex justify-end">
            <Button variant="outline" onClick={() => setSelectedCell(null)}>
              Close
            </Button>
          </div>
        }
      >
        {selectedCell && activeCellData && (
          <div className="space-y-5">
            {activeCellData.approvedLeave && (
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Leave status
                  </h3>
                  <Badge tone="warning">On leave</Badge>
                </div>
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
                  <p className="font-medium text-foreground">
                    Approved leave ·{" "}
                    {formatManilaShortDate(
                      activeCellData.approvedLeave.startDate,
                    )}{" "}
                    –{" "}
                    {formatManilaShortDate(
                      activeCellData.approvedLeave.endDate,
                    )}
                  </p>
                  {activeCellData.approvedLeave.reason && (
                    <p className="mt-1 text-muted-foreground">
                      {activeCellData.approvedLeave.reason}
                    </p>
                  )}
                </div>
              </section>
            )}

            <section className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Assigned tasks
              </h3>
              {activeCellData.tasks.length === 0 ? (
                <p className="rounded-lg border border-line bg-elev/40 px-3 py-3 text-sm text-muted-foreground">
                  No assigned tasks on this day.
                </p>
              ) : (
                <div className="space-y-2">
                  {activeCellData.tasks.map((task, idx) => (
                    <div
                      key={`${task.eventId}-${idx}`}
                      className="rounded-lg border border-line bg-elev/40 p-3"
                    >
                      <p className="text-sm font-semibold text-foreground">
                        {task.eventTitle}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {task.taskLabel}
                      </p>
                      {task.shift && (
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          Shift: {task.shift.startDateTime.slice(11, 16)} –{" "}
                          {task.shift.endDateTime.slice(11, 16)} (
                          {task.shift.plannedProductiveHours}h)
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {activeCellData.tasks.length > 0 && (
              <section className="space-y-3 border-t border-line pt-4">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Attendance
                </h3>

                {activeCellData.logs.length > 0 ? (
                  <div className="space-y-3">
                    {activeCellData.logs.map((log) => {
                      const logStatus = log.status ?? "Submitted"
                      const canSendBack =
                        canManageAttendance &&
                        logStatus === "Submitted" &&
                        !log.enteredByManager
                      const isSendingBackThis = sendBackTargetId === log.id
                      return (
                        <div
                          key={log.id}
                          className="space-y-3 rounded-lg border border-line bg-elev/30 p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <Badge
                                tone={
                                  log.attendance === "Present"
                                    ? "success"
                                    : log.attendance === "Partial"
                                      ? "warning"
                                      : "danger"
                                }
                              >
                                {log.attendance}
                              </Badge>
                              {log.enteredByManager && (
                                <Badge tone="neutral">Entered by manager</Badge>
                              )}
                            </div>
                            <Badge
                              tone={
                                logStatus === "Sent back" ? "danger" : "success"
                              }
                            >
                              {logStatus}
                            </Badge>
                          </div>

                          <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                            <div>
                              <p className="text-muted-foreground">
                                Submitted by
                              </p>
                              <p className="font-medium text-foreground">
                                {log.enteredByManager
                                  ? log.enteredByName || log.submittedByName
                                  : log.submittedByName || log.crewName}
                              </p>
                            </div>
                            <div>
                              <p className="text-muted-foreground">
                                Submission time
                              </p>
                              <p className="font-medium text-foreground">
                                {fmtDateTime(new Date(log.submittedAt).getTime())}
                              </p>
                            </div>
                          </div>

                          {log.managerNote && (
                            <div className="text-xs">
                              <p className="text-muted-foreground">
                                Manager note
                              </p>
                              <p className="mt-0.5 text-foreground">
                                {log.managerNote}
                              </p>
                            </div>
                          )}

                          {log.contributionSummary &&
                            log.contributionSummary !== log.managerNote && (
                              <div className="text-xs">
                                <p className="text-muted-foreground">Notes</p>
                                <p className="mt-0.5 text-foreground">
                                  {log.contributionSummary}
                                </p>
                              </div>
                            )}

                          {log.sendBackReason && (
                            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs">
                              <p className="font-medium text-rose-400">
                                Reason sent back
                              </p>
                              <p className="mt-0.5 text-foreground">
                                {log.sendBackReason}
                              </p>
                            </div>
                          )}

                          {log.decisionHistory &&
                            log.decisionHistory.length > 0 && (
                              <div className="space-y-1 border-t border-line/60 pt-2 text-[11px] text-muted-foreground">
                                <p className="font-medium uppercase tracking-wide">
                                  Decision history
                                </p>
                                {log.decisionHistory.map((h, i) => (
                                  <div key={`${h.at}-${i}`}>
                                    <span className="font-medium text-foreground">
                                      {h.action}
                                    </span>{" "}
                                    by {h.actorName} ·{" "}
                                    {fmtDateTime(new Date(h.at).getTime())}
                                    {h.note ? ` — ${h.note}` : ""}
                                  </div>
                                ))}
                              </div>
                            )}

                          {canSendBack && (
                            <div className="border-t border-line/60 pt-2">
                              {isSendingBackThis ? (
                                <div className="space-y-2">
                                  <label
                                    htmlFor={`send-back-reason-${log.id}`}
                                    className="block text-xs font-medium text-foreground"
                                  >
                                    Reason for sending back
                                  </label>
                                  <textarea
                                    id={`send-back-reason-${log.id}`}
                                    rows={2}
                                    maxLength={240}
                                    value={sendBackReason}
                                    onChange={(e) =>
                                      setSendBackReason(e.target.value)
                                    }
                                    placeholder="What needs to be corrected?"
                                    aria-invalid={
                                      sendBackAttempted &&
                                      Boolean(sendBackReasonError)
                                    }
                                    className={textareaCls}
                                  />
                                  {sendBackAttempted && sendBackReasonError && (
                                    <p
                                      role="alert"
                                      className="text-xs text-rose-400"
                                    >
                                      {sendBackReasonError}
                                    </p>
                                  )}
                                  <div className="flex justify-end gap-2">
                                    <Button
                                      variant="ghost"
                                      onClick={() => {
                                        setSendBackTargetId(null)
                                        setSendBackAttempted(false)
                                      }}
                                    >
                                      Cancel
                                    </Button>
                                    <Button
                                      variant="danger"
                                      onClick={() =>
                                        handleSendBackSubmit(log.id)
                                      }
                                    >
                                      Send back
                                    </Button>
                                  </div>
                                </div>
                              ) : (
                                <div className="flex justify-end">
                                  <Button
                                    variant="outline"
                                    className="h-8 px-3 text-xs"
                                    onClick={() => {
                                      setSendBackTargetId(log.id)
                                      setSendBackReason("")
                                      setSendBackAttempted(false)
                                    }}
                                  >
                                    Send back
                                  </Button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ) : canManageAttendance &&
                  selectedCell.dateKey <= todayKey &&
                  !activeCellData.approvedLeave ? (
                  <form
                    onSubmit={handleManagerEntrySubmit}
                    className="space-y-3 rounded-lg border border-line bg-elev/40 p-3"
                  >
                    <div>
                      <p className="text-sm font-medium text-foreground">
                        No attendance report
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Enter attendance for this scheduled day.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <span className="block text-xs font-medium text-foreground">
                        Mark attendance
                      </span>
                      <div
                        role="group"
                        aria-label={`${selectedCell.crewName} attendance`}
                        className="inline-flex rounded-lg border border-line bg-card p-0.5"
                      >
                        {(["Present", "Absent"] as const).map((statusOpt) => {
                          const selected = managerAttendance === statusOpt
                          return (
                            <button
                              key={statusOpt}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => setManagerAttendance(statusOpt)}
                              className={cx(
                                "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                                selected
                                  ? statusOpt === "Present"
                                    ? "bg-emerald-500/15 text-emerald-400"
                                    : "bg-rose-500/15 text-rose-400"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {statusOpt}
                            </button>
                          )
                        })}
                      </div>
                      {managerAttempted && !managerAttendance && (
                        <p role="alert" className="text-xs text-rose-400">
                          Choose Present or Absent before saving.
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="attendance-manager-reason"
                        className="block text-xs font-medium text-foreground"
                      >
                        Reason for manager entry
                      </label>
                      <textarea
                        id="attendance-manager-reason"
                        rows={2}
                        maxLength={240}
                        value={managerReason}
                        onChange={(e) => setManagerReason(e.target.value)}
                        placeholder="Briefly explain why you are entering attendance."
                        aria-invalid={
                          (managerAttempted || Boolean(managerReason)) &&
                          Boolean(managerReasonError)
                        }
                        className={textareaCls}
                      />
                      {(managerAttempted || Boolean(managerReason)) &&
                        managerReasonError && (
                          <p role="alert" className="text-xs text-rose-400">
                            {managerReasonError}
                          </p>
                        )}
                    </div>

                    <div className="flex justify-end">
                      <Button
                        type="submit"
                        disabled={!managerAttendance || Boolean(managerReasonError)}
                      >
                        Enter attendance
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-2 rounded-lg border border-line bg-elev/40 p-3">
                    <p className="text-sm font-medium text-foreground">
                      No attendance report
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {activeCellData.approvedLeave
                        ? "This crew member is on approved leave."
                        : selectedCell.dateKey <= todayKey
                          ? "No Ground Crew attendance log has been submitted for this scheduled day."
                          : "Attendance can be logged on or after this scheduled day."}
                    </p>
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </Drawer>
    </div>
  )
}
