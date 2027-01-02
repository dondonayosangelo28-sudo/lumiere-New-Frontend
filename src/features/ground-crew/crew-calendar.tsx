import { createPortal } from "react-dom"
import { useEffect, useRef, useState } from "react"
import {
  ArrowRight,
  CalendarDays,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Plus,
  Star,
  X,
} from "lucide-react"
import DateField from "./date-field"
import VenueDetails from "./VenueDetails"
import { fmtDateTime } from "../../auth/manilaTime"
import Modal from "../../components/overlay/Modal"
import { OverlayContainerProvider } from "../../components/overlay/OverlayLayer"
import { ProofUpload } from "./proof-upload"
import { ReferencePhotoViewer, type ReferencePhoto } from "./reference-photos"
import type { EventData } from "./events"
import { getManilaTodayKey, normalizeEmail, type EventScopeInfo } from "./ground-crew-model"
import { crewWorkDays } from "../../operations/crew-plan"
import { findLeaveOverlapRanges, type LeaveDateInterval } from "../../operations/store"
import { addDays, toDateKey } from "./schedule-dates"
import { lockModalScroll } from "./modal-scroll"
import { PageHeader } from "../../components/ui/ui"

type CalendarEvent = EventData & {
  eventMarks: Record<string, AttendanceMark[]>
  location: { venue: string; address: string }
}
type LeavePhoto = { id: string; label: string; file?: File; src?: string }
export type LeaveRequest = {
  id: number
  submittedAt?: string
  from: string
  to: string
  message: string
  status: "Waiting for checking" | "Approved" | "Declined" | "Adjusted"
  type?: string
  decisionNote?: string
  adjustedFrom?: string
  adjustedTo?: string
  photos?: LeavePhoto[]
}

const weekdayLabels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
const formatDate = (value: string, currentYear?: number) => {
  if (!value) return ""
  const date = new Date(`${value}T12:00:00`)
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== currentYear && { year: "numeric" }),
  })
}
const formatRequestDates = (from: string, to: string, currentYear?: number) =>
  from === to
    ? formatDate(from, currentYear)
    : `${formatDate(from, currentYear)} – ${formatDate(to, currentYear)}`
type AttendanceMark = "Present" | "Absent" | "No report"
const attendanceMarkClass: Record<AttendanceMark, string> = {
  Present: "mark-present",
  Absent: "mark-absent",
  "No report": "mark-no-report",
}
const requestStatusClass: Record<LeaveRequest["status"], string> = {
  "Waiting for checking": "request-waiting",
  Approved: "request-approved",
  Declined: "request-declined",
  Adjusted: "request-adjusted",
}

const LEAD_ATTENDANCE_NOTE = "Attendance is managed by you."
const CREW_ATTENDANCE_NOTE = "Attendance is taken by your team lead."

export type SelectedDayAttendanceNotes = {
  sharedNote: string | null
  perEventNotes: Record<string, string[]>
}

export function getSelectedDayAttendanceNotes(
  selectedKey: string,
  selectedEvents: readonly Pick<CalendarEvent, "id" | "dateKey">[],
  eventScopes: readonly EventScopeInfo[],
  workerEmail: string,
  workerAccountId?: number | string | null,
): SelectedDayAttendanceNotes {
  if (!selectedKey || selectedEvents.length === 0) {
    return { sharedNote: CREW_ATTENDANCE_NOTE, perEventNotes: {} }
  }
  const cleanEmail = normalizeEmail(workerEmail)
  const workerRef = { accountId: workerAccountId, email: cleanEmail }
  const scopeByEventId = new Map(eventScopes.map((s) => [s.order.eventId, s]))

  const eventSummaries = selectedEvents.map((event) => {
    const scope = scopeByEventId.get(event.id)
    if (!scope || (!cleanEmail && !workerAccountId)) {
      return { id: event.id, hasLead: false, hasCrew: true, notes: [CREW_ATTENDANCE_NOTE] }
    }
    const activeJobs = scope.assignedJobs.filter((j) =>
      crewWorkDays(scope.order, workerRef, j.job).includes(selectedKey),
    )
    const hasOnsiteOnDay =
      scope.hasOnsite &&
      (crewWorkDays(scope.order, workerRef).includes(selectedKey) || event.dateKey === selectedKey)

    let hasProdLead = activeJobs.some((j) => j.isProductionLead)
    let hasProdCrew = activeJobs.some((j) => !j.isProductionLead)
    let hasOnsiteLead = hasOnsiteOnDay && scope.isOnsiteLead
    let hasOnsiteCrew = hasOnsiteOnDay && !scope.isOnsiteLead

    if (!hasProdLead && !hasProdCrew && !hasOnsiteLead && !hasOnsiteCrew) {
      if (scope.hasOnsite) {
        hasOnsiteLead = scope.isOnsiteLead
        hasOnsiteCrew = !scope.isOnsiteLead
      } else if (scope.hasProduction) {
        hasProdLead = scope.isProductionLeadOnAnyJob
        hasProdCrew = !scope.isProductionLeadOnAnyJob
      } else {
        hasOnsiteCrew = true
      }
    }

    const hasLead = hasProdLead || hasOnsiteLead
    const hasCrew = hasProdCrew || hasOnsiteCrew

    if (hasLead && !hasCrew) {
      return { id: event.id, hasLead: true, hasCrew: false, notes: [LEAD_ATTENDANCE_NOTE] }
    }
    if (hasCrew && !hasLead) {
      return { id: event.id, hasLead: false, hasCrew: true, notes: [CREW_ATTENDANCE_NOTE] }
    }

    const notes: string[] = []
    if (hasProdLead && hasProdCrew) {
      notes.push("You manage attendance for some production tasks. Your team lead handles the others.")
    } else if (hasProdLead) {
      notes.push(`Production: ${LEAD_ATTENDANCE_NOTE}`)
    } else if (hasProdCrew) {
      notes.push(`Production: ${CREW_ATTENDANCE_NOTE}`)
    }
    if (hasOnsiteLead) {
      notes.push(`Onsite: ${LEAD_ATTENDANCE_NOTE}`)
    } else if (hasOnsiteCrew) {
      notes.push(`Onsite: ${CREW_ATTENDANCE_NOTE}`)
    }
    return { id: event.id, hasLead, hasCrew, notes }
  })

  const allLeadOnly = eventSummaries.every((e) => e.hasLead && !e.hasCrew)
  const allCrewOnly = eventSummaries.every((e) => e.hasCrew && !e.hasLead)

  if (allLeadOnly) return { sharedNote: LEAD_ATTENDANCE_NOTE, perEventNotes: {} }
  if (allCrewOnly) return { sharedNote: CREW_ATTENDANCE_NOTE, perEventNotes: {} }

  const perEventNotes: Record<string, string[]> = {}
  for (const summary of eventSummaries) {
    perEventNotes[summary.id] = summary.notes
  }
  return { sharedNote: null, perEventNotes }
}

export default function CrewCalendar({
  events,
  eventScopes = [],
  workerAccountId,
  workerEmail = "",
  attendanceMarks,
  requests,
  setRequests,
  onsiteEventLead,
}: {
  events: CalendarEvent[]
  eventScopes?: EventScopeInfo[]
  workerAccountId?: number | string | null
  workerEmail?: string
  onsiteEventLead: string
  attendanceMarks: Record<string, AttendanceMark[]>
  requests: LeaveRequest[]
  setRequests: (value: LeaveRequest) => Promise<boolean>
}) {
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const [viewDate, setViewDate] = useState(() => {
    const current = new Date(getManilaTodayKey() + "T12:00:00")
    return new Date(current.getFullYear(), current.getMonth(), 1)
  })
  const monthDays = Array.from(
    {
      length: new Date(
        viewDate.getFullYear(),
        viewDate.getMonth() + 1,
        0,
      ).getDate(),
    },
    (_, index) => index + 1,
  )
  const leadingDays =
    (new Date(viewDate.getFullYear(), viewDate.getMonth(), 1).getDay() + 6) % 7
  const selectedMonth = viewDate.toLocaleDateString("en-US", { month: "long" })
  const today = new Date(getManilaTodayKey() + "T12:00:00")
  const changeMonth = (offset: number) => {
    setViewDate(
      new Date(viewDate.getFullYear(), viewDate.getMonth() + offset, 1),
    )
    setSelectedDay(null)
  }
  const [showForm, setShowForm] = useState(false)
  const [closingSheet, setClosingSheet] = useState(false)
  const closeTimer = useRef<number | undefined>(undefined)
  const [showAllRequests, setShowAllRequests] = useState(false)
  const [selectedRequest, setSelectedRequest] = useState<LeaveRequest | null>(null)
  const requestedDays = selectedRequest
    ? (Date.parse(selectedRequest.to) - Date.parse(selectedRequest.from)) / 86_400_000 + 1
    : 0
  const lastRequestTriggerRef = useRef<HTMLButtonElement | null>(null)
  const savedScrollYRef = useRef<number | null>(null)
  const [sentNotice, setSentNotice] = useState(false)
  const [message, setMessage] = useState("")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [todayKeyForLeave, setTodayKeyForLeave] = useState(() =>
    getManilaTodayKey(),
  )
  const [dateValidationError, setDateValidationError] = useState("")
  const [toNeedsSelection, setToNeedsSelection] = useState(false)
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([])
  const [attachmentError, setAttachmentError] = useState("")
  const [viewerPhotos, setViewerPhotos] = useState<ReferencePhoto[] | null>(
    null,
  )
  const [viewerIndex, setViewerIndex] = useState(0)
  const viewerUrls = useRef<string[]>([])
  const sheetRef = useRef<HTMLDivElement>(null)
  const sheetDragStart = useRef<{ y: number; time: number } | null>(null)
  const [sheetDragOffset, setSheetDragOffset] = useState(0)
  const requestLeaveTriggerRef = useRef<HTMLButtonElement>(null)
  const leaveSubmitLock = useRef(false)
  const earliestLeaveDate = addDays(todayKeyForLeave, 1)
  const rangeError =
    from && to && to < from ? "To date cannot be before From date." : ""
  const existingBlockingLeaves: LeaveDateInterval[] = requests
    .filter((request) => request.status !== "Declined")
    .map((request) => ({
      start:
        request.status === "Approved" || request.status === "Adjusted"
          ? (request.adjustedFrom ?? request.from)
          : request.from,
      end:
        request.status === "Approved" || request.status === "Adjusted"
          ? (request.adjustedTo ?? request.to)
          : request.to,
    }))
  const overlapRanges =
    from &&
      to &&
      from >= earliestLeaveDate &&
      to >= earliestLeaveDate &&
      to >= from &&
      !dateValidationError &&
      !rangeError
      ? findLeaveOverlapRanges(from, to, existingBlockingLeaves)
      : []
  const overlapError =
    overlapRanges.length > 0
      ? `Overlaps existing leave on ${overlapRanges
        .map((r) => formatRequestDates(r.start, r.end, today.getFullYear()))
        .join(", ")}.`
      : ""
  const canSubmit = Boolean(
    message.trim() &&
    from >= earliestLeaveDate &&
    to >= earliestLeaveDate &&
    to >= from &&
    !rangeError &&
    !dateValidationError &&
    !overlapError,
  )
  const messageCountClass =
    message.length >= 1000
      ? "is-at-limit"
      : message.length >= 900
        ? "is-near-limit"
        : ""
  const handleFromChange = (nextFrom: string) => {
    if (!nextFrom && from && from < addDays(getManilaTodayKey(), 1))
      setDateValidationError("Choose a date from tomorrow onward.")
    setFrom(nextFrom)
    if (to && nextFrom && to < nextFrom) {
      setTo("")
      setToNeedsSelection(true)
    } else if (nextFrom) setToNeedsSelection(false)
    if (
      nextFrom >= addDays(getManilaTodayKey(), 1) &&
      to >= addDays(getManilaTodayKey(), 1) &&
      (!nextFrom || to >= nextFrom)
    )
      setDateValidationError("")
  }
  const handleToChange = (nextTo: string) => {
    if (!nextTo && to && to < addDays(getManilaTodayKey(), 1))
      setDateValidationError("Choose a date from tomorrow onward.")
    setTo(nextTo)
    if (nextTo) setToNeedsSelection(false)
    if (
      from >= addDays(getManilaTodayKey(), 1) &&
      nextTo >= from &&
      nextTo >= addDays(getManilaTodayKey(), 1)
    )
      setDateValidationError("")
  }
  useEffect(() => {
    if (!showForm) return
    const refreshToday = () => setTodayKeyForLeave(getManilaTodayKey())
    refreshToday()
    const timer = window.setInterval(refreshToday, 30_000)
    return () => window.clearInterval(timer)
  }, [showForm])
  useEffect(() => {
    if (!showForm) return
    const earliest = addDays(todayKeyForLeave, 1)
    const invalidFrom = Boolean(from && from < earliest)
    const invalidTo = Boolean(to && to < earliest)
    if (invalidFrom || invalidTo) {
      if (invalidFrom) setFrom("")
      if (invalidTo) setTo("")
      setDateValidationError("Choose a date from tomorrow onward.")
    }
  }, [showForm, todayKeyForLeave])
  useEffect(() => {
    if (!showForm) return
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const releaseScroll = lockModalScroll()
    sheetRef.current?.focus()
    const handleSheetKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (
          sheetRef.current?.querySelector('.date-field-trigger[aria-expanded="true"]') ||
          document.querySelector(".reference-viewer")
        )
          return
        closeSheet()
        return
      }
      if (event.key !== "Tab" || !sheetRef.current) return
      const focusable = Array.from(
        sheetRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      )
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === sheetRef.current)
      ) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
    const handleBrowserBack = () => closeSheet()
    document.addEventListener("keydown", handleSheetKeyDown)
    window.addEventListener("popstate", handleBrowserBack)
    return () => {
      document.removeEventListener("keydown", handleSheetKeyDown)
      window.removeEventListener("popstate", handleBrowserBack)
      releaseScroll()
      previousFocus?.focus()
    }
  }, [showForm])
  useEffect(() => {
    if (!sentNotice) return
    const timer = setTimeout(() => setSentNotice(false), 2600)
    return () => clearTimeout(timer)
  }, [sentNotice])
  const isViewingTodayMonth =
    viewDate.getFullYear() === today.getFullYear() &&
    viewDate.getMonth() === today.getMonth()
  const detailDay = selectedDay ?? (isViewingTodayMonth ? today.getDate() : null)
  const selectedKey =
    detailDay !== null
      ? toDateKey(new Date(viewDate.getFullYear(), viewDate.getMonth(), detailDay))
      : ""
  const selectedEvents = selectedKey
    ? events.filter(
      (e) => e.days.includes(selectedKey) || e.dateKey === selectedKey,
    )
    : []
  const reserved = new Set(events.flatMap((e) => e.days))
  const leaveDays = new Set<string>()
  requests
    .filter(
      (request) =>
        request.status === "Approved" || request.status === "Adjusted",
    )
    .forEach((request) => {
      const startDate = new Date(
        `${request.adjustedFrom ?? request.from}T12:00:00`,
      )
      const endDate = new Date(`${request.adjustedTo ?? request.to}T12:00:00`)
      for (
        const date = new Date(startDate);
        date <= endDate;
        date.setDate(date.getDate() + 1)
      ) {
        leaveDays.add(toDateKey(date))
      }
    })
  const selectedAssigned = selectedKey ? reserved.has(selectedKey) : false
  const selectedAttendance = selectedKey ? (attendanceMarks[selectedKey] ?? []) : []
  const selectedLeave = selectedKey ? leaveDays.has(selectedKey) : false
  const selectedAttendanceNotes = getSelectedDayAttendanceNotes(
    selectedKey,
    selectedEvents,
    eventScopes,
    workerEmail,
    workerAccountId,
  )
  const closeViewer = () => {
    viewerUrls.current.forEach((url) => URL.revokeObjectURL(url))
    viewerUrls.current = []
    setViewerPhotos(null)
  }
  const openRequestDetails = (
    request: LeaveRequest,
    trigger: HTMLButtonElement,
  ) => {
    lastRequestTriggerRef.current = trigger
    savedScrollYRef.current = window.scrollY
    setSelectedRequest(request)
  }
  const closeRequestDetails = () => {
    const scrollY = savedScrollYRef.current
    const trigger = lastRequestTriggerRef.current
    setSelectedRequest(null)
    requestAnimationFrame(() => {
      trigger?.focus({ preventScroll: true })
      if (scrollY !== null) {
        window.scrollTo({ top: scrollY })
      }
    })
  }
  const openViewer = (photos: LeavePhoto[], index: number) => {
    closeViewer()
    const references = photos.map((photo) => {
      if (!photo.file)
        return { id: photo.id, label: photo.label, src: photo.src }
      const src = URL.createObjectURL(photo.file)
      viewerUrls.current.push(src)
      return { id: photo.id, label: photo.label, src }
    })
    setViewerPhotos(references)
    setViewerIndex(index)
  }
  useEffect(
    () => () => viewerUrls.current.forEach((url) => URL.revokeObjectURL(url)),
    [],
  )
  const closeSheet = () => {
    setClosingSheet(true)
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(
      () => {
        setShowForm(false)
        setClosingSheet(false)
      },
      document.documentElement.hasAttribute("data-reduce-motion") ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? 120
        : 280,
    )
    setAttachmentFiles([])
    setAttachmentError("")
    setSheetDragOffset(0)
    sheetDragStart.current = null
  }
  const sheetDragProps = {
    onPointerDown: (event: React.PointerEvent<HTMLSpanElement>) => {
      sheetDragStart.current = { y: event.clientY, time: performance.now() }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove: (event: React.PointerEvent<HTMLSpanElement>) => {
      if (sheetDragStart.current)
        setSheetDragOffset(
          Math.max(0, event.clientY - sheetDragStart.current.y),
        )
    },
    onPointerUp: (event: React.PointerEvent<HTMLSpanElement>) => {
      if (!sheetDragStart.current) return
      const distance = Math.max(0, event.clientY - sheetDragStart.current.y)
      const velocity =
        distance / Math.max(1, performance.now() - sheetDragStart.current.time)
      sheetDragStart.current = null
      setSheetDragOffset(0)
      if (distance > 120 || velocity > 0.65) closeSheet()
    },
    onPointerCancel: () => {
      sheetDragStart.current = null
      setSheetDragOffset(0)
    },
  }
  const cancel = () => {
    setFrom("")
    setTo("")
    setMessage("")
    setDateValidationError("")
    setToNeedsSelection(false)
    closeSheet()
  }
  const addAttachments = (selected: File[]) => {
    const valid: File[] = []
    let hasInvalidFile = false
    selected.forEach((file) => {
      const extension = file.name.split(".").pop()?.toLowerCase()
      const acceptedMimeTypes = [
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/webp",
        "image/heic",
      ]
      const acceptedExtensions = ["jpg", "jpeg", "png", "webp", "heic"]
      const allowedType =
        acceptedMimeTypes.includes(file.type.toLowerCase()) ||
        (!file.type && acceptedExtensions.includes(extension ?? ""))
      if (!allowedType || file.size > 8 * 1024 * 1024) hasInvalidFile = true
      else valid.push(file)
    })
    const available = Math.max(0, 3 - attachmentFiles.length)
    setAttachmentFiles((current) => [
      ...current,
      ...valid.slice(0, Math.max(0, 3 - current.length)),
    ])
    setAttachmentError(
      valid.length > available
        ? "You can attach up to 3 photos."
        : hasInvalidFile
          ? "Only images up to 8 MB"
          : "",
    )
  }
  const submit = async () => {
    const earliest = addDays(getManilaTodayKey(), 1)
    const invalidFrom = Boolean(from && from < earliest)
    const invalidTo = Boolean(to && to < earliest)
    if (invalidFrom || invalidTo) {
      if (invalidFrom) setFrom("")
      if (invalidTo) setTo("")
      setDateValidationError("Choose a date from tomorrow onward.")
      return
    }
    if (
      !canSubmit ||
      from < earliest ||
      to < earliest ||
      Boolean(overlapError) ||
      leaveSubmitLock.current
    )
      return
    leaveSubmitLock.current = true
    const photos = attachmentFiles.map((file, index) => ({
      id: `${Date.now()}-${index}`,
      label: file.name,
      file,
    }))
    if (
      !(await setRequests({
        id: Date.now(),
        from,
        to,
        message: message.trim(),
        status: "Waiting for checking",
        ...(photos.length > 0 && { photos }),
      }))
    ) {
      leaveSubmitLock.current = false
      return
    }
    setFrom("")
    setTo("")
    setMessage("")
    setAttachmentFiles([])
    setAttachmentError("")
    closeSheet()
    setSentNotice(true)
  }

  return (
    <>
      <div className="hidden lg:block">
        <PageHeader
          crumbs={["Calendar"]}
          title="Calendar"
          subtitle="Your assignments, attendance results, and leave."
          actions={
            <div className="calendar-month-control">
              <button
                className="icon-button"
                aria-label="Previous month"
                onClick={() => changeMonth(-1)}
              >
                <ChevronLeft size={17} />
              </button>
              <b>
                {selectedMonth} {viewDate.getFullYear()}
              </b>
              <button
                className="icon-button"
                aria-label="Next month"
                onClick={() => changeMonth(1)}
              >
                <ChevronRight size={17} />
              </button>
            </div>
          }
        />
      </div>
      <div className="calendar-heading lg:hidden">
        <div>
          <PageTitle
            title="Calendar"
            description="Your assignments, attendance results, and leave."
          />
        </div>
        <div className="calendar-month-control">
          <button
            className="icon-button"
            aria-label="Previous month"
            onClick={() => changeMonth(-1)}
          >
            <ChevronLeft size={17} />
          </button>
          <b>
            {selectedMonth} {viewDate.getFullYear()}
          </b>
          <button
            className="icon-button"
            aria-label="Next month"
            onClick={() => changeMonth(1)}
          >
            <ChevronRight size={17} />
          </button>
        </div>
      </div>
      <div className="calendar-layout">
        <section className="panel-card calendar-panel">
          <div className="calendar-weekdays">
            {weekdayLabels.map((day) => (
              <span key={day}>{day}</span>
            ))}
          </div>
          <div className="calendar-grid">
            {Array.from({ length: leadingDays }).map((_, i) => (
              <span key={`empty-${i}`} />
            ))}
            {monthDays.map((day) => {
              const dayKey = toDateKey(
                new Date(viewDate.getFullYear(), viewDate.getMonth(), day),
              )
              const assigned = reserved.has(dayKey),
                attendance = attendanceMarks[dayKey] ?? [],
                onLeave = leaveDays.has(dayKey)
              const hasEvent = events.some((event) => event.dateKey === dayKey)
              const isToday = dayKey === toDateKey(today)
              const column = (leadingDays + day - 1) % 7
              const leaveEdges = onLeave
                ? [
                  !leaveDays.has(addDays(dayKey, -1))
                    ? "calendar-leave-inset-left"
                    : column === 0
                      ? "calendar-leave-edge-left"
                      : "",
                  !leaveDays.has(addDays(dayKey, 1))
                    ? "calendar-leave-inset-right"
                    : column === 6
                      ? "calendar-leave-edge-right"
                      : "",
                ].join(" ")
                : ""
              const dayMarks = [
                ...(assigned
                  ? [
                    {
                      key: "assigned",
                      className: "mark-assigned",
                      title: "Assigned",
                    },
                  ]
                  : []),
                ...attendance.map((status) => ({
                  key: status,
                  className: attendanceMarkClass[status],
                  title: status,
                })),
                ...(onLeave
                  ? [{ key: "leave", className: "mark-leave", title: "Leave" }]
                  : []),
              ].slice(0, 3)
              return (
                <button
                  key={day}
                  className={`calendar-day ${selectedDay === day ? "calendar-day-selected" : ""
                    } ${isToday ? "calendar-day-today" : ""} ${onLeave ? `calendar-day-leave ${leaveEdges}` : ""
                    }`}
                  aria-label={`${day} ${selectedMonth} ${viewDate.getFullYear()} ${assigned ? "Assigned" : ""
                    } ${attendance.join(" ")} ${onLeave ? "Leave" : ""}${hasEvent ? ", Event start" : ""}`}
                  aria-current={isToday ? "date" : undefined}
                  aria-pressed={selectedDay === day}
                  onClick={() => setSelectedDay(day)}
                >
                  <span className="calendar-day-number">{day}</span>
                  <span className="calendar-day-marks">
                    {dayMarks.map((mark) => (
                      <i
                        key={mark.key}
                        className={`calendar-mark ${mark.className}`}
                        title={mark.title}
                      />
                    ))}
                    {hasEvent && (
                      <Star className="calendar-event-start" size={9} aria-hidden="true">
                        <title>Event start</title>
                      </Star>
                    )}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="calendar-legend">
            <span>
              <i className="calendar-mark mark-assigned" /> Assigned
            </span>
            <span>
              <i className="calendar-mark mark-present" /> Present
            </span>
            <span>
              <i className="calendar-mark mark-absent" /> Absent
            </span>
            <span>
              <i className="calendar-mark mark-no-report" /> No report
            </span>
            <span>
              <i className="calendar-mark mark-leave" /> Leave
            </span>
          </div>
        </section>
        <aside className="panel-card calendar-selected">
          <div className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground">
            {selectedKey === toDateKey(today) && (
              <><span className="text-foreground">TODAY</span> · </>
            )}
            SELECTED DAY
          </div>
          <h2>
            {detailDay !== null
              ? `${selectedMonth} ${detailDay}, ${viewDate.getFullYear()}`
              : `${selectedMonth} ${viewDate.getFullYear()}`}
          </h2>
          {detailDay === null ? (
            <p className="form-intro">
              Select a date to view assignments, attendance, and leave.
            </p>
          ) : (
            <>
              <div className="calendar-day-status empty:hidden!">
                {selectedAttendance.filter((status) => status !== "Present").map((status) => (
                  <span className="task-state calendar-chip" key={status}>
                    <i className={`calendar-mark ${attendanceMarkClass[status]}`} />
                    {status}
                  </span>
                ))}
                {selectedLeave && (
                  <span className="task-state calendar-chip">
                    <i className="calendar-mark mark-leave" />
                    Leave
                  </span>
                )}
                {!selectedAssigned &&
                  selectedAttendance.length === 0 &&
                  !selectedLeave && (
                    <span className="task-state">No assignment</span>
                  )}
              </div>
              {selectedEvents.length ? (
                <div className="calendar-event-list">
                  {selectedEvents.map((event) => (
                    <div className="calendar-event-line" key={event.id + selectedKey}>
                      <div className="flex items-baseline justify-between gap-3">
                        <b>{event.name}</b>
                        <span className="flex shrink-0 flex-col items-end" aria-label="Your attendance">
                          {event.eventMarks[selectedKey]?.map((mark) => (
                            <span key={mark} className="work-status" data-tone={
                              mark === "Present" ? "done" : mark === "Absent" ? "urgent" : "open"
                            }>{mark}</span>
                          ))}
                        </span>
                      </div>
                      <small className="mt-1 flex items-center gap-2">
                        <span className="calendar-event-dot" aria-hidden="true" />
                        {[event.production && "Production", event.onsite && "Onsite"].filter(Boolean).join(" · ")}
                      </small>
                      {event.onsite && event.time && (
                        <small className="mt-3 flex items-center gap-2">
                          <Clock size={16} aria-hidden /> {event.time}
                        </small>
                      )}
                      {event.onsite && event.location.venue && (
                        <div className="mt-2.5">
                          <VenueDetails {...event.location} />
                        </div>
                      )}
                      {selectedAttendanceNotes.perEventNotes[event.id]?.length > 0 && (
                        <div className="calendar-note">
                          {selectedAttendanceNotes.perEventNotes[event.id].map((note) => (
                            <p key={note}>{note}</p>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="form-intro">No events assigned for this day.</p>
              )}
            </>
          )}
          {(selectedAttendanceNotes.sharedNote || onsiteEventLead) && (
            <div className="calendar-note">
              <p>
                {selectedAttendanceNotes.sharedNote}
                {selectedAttendanceNotes.sharedNote && onsiteEventLead ? " " : ""}
                {onsiteEventLead && "Today’s Event Lead · " + onsiteEventLead}
              </p>
            </div>
          )}
        </aside>
      </div>
      <section className="panel-card leave-panel">
        <div className="panel-head">
          <div>
            <div className="eyebrow">TIME AWAY</div>
            <h2>My requests</h2>
            <p>Reviewed by Warehouse Operations.</p>
          </div>
          <button
            ref={requestLeaveTriggerRef}
            className="primary-button leave-request-button"
            onClick={() => {
              leaveSubmitLock.current = false
              setClosingSheet(false)
              setShowForm(true)
            }}
          >
            <Plus size={15} /> Request leave
          </button>
        </div>
        {sentNotice && (
          <p className="leave-sent-notice" role="status">
            <Check size={14} aria-hidden="true" />
            Request added to My requests.
          </p>
        )}
        {showForm &&
          createPortal(
            <div
              className={`leave-sheet-backdrop${closingSheet ? " is-closing" : ""
                }`}
              onClick={closeSheet}
            >
              <div
                className={`leave-sheet gc-leave-sheet${sheetDragOffset !== 0 ? " is-dragging" : ""
                  }${closingSheet ? " is-closing" : ""}`}
                role="dialog"
                aria-modal="true"
                aria-labelledby="leave-sheet-title"
                ref={sheetRef}
                tabIndex={-1}
                onClick={(event) => event.stopPropagation()}
                style={{ transform: `translateY(${sheetDragOffset}px)` }}
              >
                <span
                  className="leave-sheet-handle"
                  aria-hidden="true"
                  {...sheetDragProps}
                  style={{ touchAction: "none" }}
                />
                <header className="leave-sheet-head">
                  <div>
                    <div className="eyebrow">TIME AWAY</div>
                    <h2 id="leave-sheet-title">Request leave</h2>
                  </div>
                  <button
                    type="button"
                    className="icon-button hidden lg:inline-flex"
                    aria-label="Close request form"
                    onClick={closeSheet}
                  >
                    <X size={16} />
                  </button>
                </header>
                <OverlayContainerProvider value={sheetRef}>
                  <div className="leave-form leave-sheet-body">
                    <div>
                      <label
                        className="field-label leave-message-label"
                        htmlFor="leave-message"
                      >
                        <span>Message</span>
                        <span
                          className={`leave-message-count ${messageCountClass}`}
                        >
                          {message.length}/1000
                        </span>
                      </label>
                      <textarea
                        id="leave-message"
                        maxLength={1000}
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        placeholder="Share the reason for your request"
                      />
                    </div>
                    <div className="leave-date-fields">
                      <DateField
                        id="leave-from"
                        label="From date"
                        value={from}
                        min={earliestLeaveDate}
                        onChange={handleFromChange}
                      />
                      <DateField
                        id="leave-to"
                        label="To date"
                        value={to}
                        min={from || earliestLeaveDate}
                        onChange={handleToChange}
                      />
                      {(!from ||
                        toNeedsSelection ||
                        dateValidationError ||
                        rangeError ||
                        overlapError) && (
                          <div className="leave-date-guidance">
                            {!dateValidationError && !rangeError && !overlapError && (
                              <p className="date-field-hint">
                                {!from
                                  ? "Leave can be requested from tomorrow onward."
                                  : "Choose an end date"}
                              </p>
                            )}
                            {(dateValidationError || rangeError || overlapError) && (
                              <p className="error-text" role="alert">
                                {dateValidationError || rangeError || overlapError}
                              </p>
                            )}
                          </div>
                        )}
                    </div>
                    <div className="leave-attachment-group">
                      <ProofUpload
                        id="leave-proof"
                        title="Attach proof"
                        files={attachmentFiles}
                        onChange={(files) => {
                          setAttachmentFiles(files)
                          setAttachmentError("")
                        }}
                        onFilesSelected={addAttachments}
                        onView={(index) =>
                          openViewer(
                            attachmentFiles.map((file, fileIndex) => ({
                              id: `${file.name}-${fileIndex}`,
                              label: file.name,
                              file,
                            })),
                            index,
                          )
                        }
                        maxFiles={3}
                        className="leave-attachments compact-proof-upload"
                        compact
                        accept=".jpg,.jpeg,.png,.webp,.heic,image/jpeg,image/png,image/webp,image/heic"
                        optionalLabel="Optional"
                        counter={`${attachmentFiles.length} of 3`}
                        disabledLabel="Maximum of 3 photos"
                        hint="Medical certificate or other proof. For Warehouse Operations review."
                      />
                      {attachmentError && (
                        <p className="error-text" role="alert">
                          {attachmentError}
                        </p>
                      )}
                    </div>
                  </div>
                </OverlayContainerProvider>
                <footer className="leave-sheet-footer">
                  <button
                    type="button"
                    className="leave-close-button"
                    onClick={cancel}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="primary-button"
                    disabled={!canSubmit}
                    onClick={submit}
                  >
                    Submit request <ArrowRight size={15} className="hidden lg:inline" />
                  </button>
                </footer>
              </div>
            </div>,
            document.getElementById("crew-overlays")!,
          )}
        {requests.length ? (
          <div className="leave-request-list">
            <div id="leave-request-rows">
              {[...requests]
                .sort((a, b) => b.id - a.id)
                .slice(0, showAllRequests ? undefined : 3)
                .map((request) => {
                  const displayDates = formatRequestDates(
                    request.adjustedFrom ?? request.from,
                    request.adjustedTo ?? request.to,
                    today.getFullYear(),
                  )
                  return (
                    <article className="leave-request" key={request.id}>
                      <button
                        type="button"
                        className="leave-request-trigger"
                        aria-label={`View leave request details for ${displayDates}`}
                        onClick={(e) =>
                          openRequestDetails(request, e.currentTarget)
                        }
                      />
                      <div className="leave-request-heading">
                        <span className="leave-request-dates">
                          {displayDates}
                        </span>
                        <span
                          className={`task-state request-status ${requestStatusClass[request.status]}`}
                        >
                          {request.status}
                        </span>
                      </div>
                      {(request.type ||
                        request.message ||
                        request.photos?.length) && (
                          <div className="leave-request-reason">
                            <span className="leave-request-reason-text">
                              {request.type && (
                                <span>
                                  {request.type}
                                  {request.message && " · "}
                                </span>
                              )}
                              {request.message}
                            </span>
                            {request.photos?.length ? (
                              <button
                                type="button"
                                className="leave-request-photos"
                                aria-label={`View ${request.photos.length} ${request.photos.length === 1 ? "photo" : "photos"
                                  }`}
                                onClick={() => openViewer(request.photos!, 0)}
                              >
                                <Camera size={12} aria-hidden="true" />
                                {request.photos.length}{" "}
                                {request.photos.length === 1 ? "photo" : "photos"}
                              </button>
                            ) : null}
                          </div>
                        )}
                      {request.decisionNote && (
                        <div className="leave-request-note">
                          Manager’s note: {request.decisionNote}
                        </div>
                      )}
                    </article>
                  )
                })}
            </div>
            {requests.length > 3 && (
              <button
                type="button"
                className="leave-request-toggle"
                aria-expanded={showAllRequests}
                aria-controls="leave-request-rows"
                onClick={() => setShowAllRequests(!showAllRequests)}
              >
                {showAllRequests
                  ? "Show less"
                  : `Show all (${requests.length})`}
              </button>
            )}
          </div>
        ) : (
          <p className="form-intro leave-empty">No leave requests yet.</p>
        )}
      </section>
      <Modal
        open={Boolean(selectedRequest) && !viewerPhotos}
        onClose={closeRequestDetails}
        title="Leave request details"
        hideHeader
        compact
        panelClassName={selectedRequest?.status === "Waiting for checking"
          ? "leave-request-details-modal max-w-[400px]! pb-0!"
          : "leave-request-details-modal max-w-[400px]!"}
      >
        {selectedRequest && (
          <div className="space-y-4 text-sm">
            <header className="-mx-5 flex items-center justify-between gap-3 border-b border-line px-5 pb-3">
              <h2 className="text-[15px] font-semibold text-foreground">Leave request details</h2>
              <button
                type="button"
                aria-label="Close leave request details"
                onClick={closeRequestDetails}
                className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-elev hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="rounded-xl border border-line bg-elev/35 px-3.5 py-3">
              <div className="flex items-center gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-card text-muted-foreground">
                  <CalendarDays size={16} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">Requested dates</p>
                  <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <p className="font-semibold text-foreground">
                      {formatRequestDates(selectedRequest.from, selectedRequest.to)}
                    </p>
                    {requestedDays > 0 && (
                      <span className="text-xs text-muted-foreground">
                        · {requestedDays} {requestedDays === 1 ? "day" : "days"}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <span className={`task-state request-status mt-2.5 ${requestStatusClass[selectedRequest.status]}`}>
                {selectedRequest.status}
              </span>
              {((selectedRequest.adjustedFrom ?? selectedRequest.from) !== selectedRequest.from ||
                (selectedRequest.adjustedTo ?? selectedRequest.to) !== selectedRequest.to) && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-line pt-2.5">
                    <p className="text-xs text-muted-foreground">Approved dates</p>
                    <p className="text-xs font-semibold text-foreground">
                      {formatRequestDates(
                        selectedRequest.adjustedFrom ?? selectedRequest.from,
                        selectedRequest.adjustedTo ?? selectedRequest.to,
                      )}
                    </p>
                  </div>
                )}
            </div>

            <details className="group space-y-2.5 border-t border-line pt-3">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-sm text-xs font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                <ChevronRight size={13} aria-hidden="true" className="transition-transform group-open:rotate-90" />
                <span className="flex-1">{selectedRequest.photos?.length ? "Reason & attached photos" : "Reason"}</span>
                {Boolean(selectedRequest.photos?.length) && (
                  <span className="font-medium tabular-nums text-muted-foreground">
                    {selectedRequest.photos?.length} {selectedRequest.photos?.length === 1 ? "photo" : "photos"}
                  </span>
                )}
              </summary>
              <p className="whitespace-pre-wrap break-words leading-relaxed text-muted-foreground">
                {selectedRequest.type && (
                  <span className="font-semibold">
                    {selectedRequest.type}
                    {selectedRequest.message ? " · " : ""}
                  </span>
                )}
                {selectedRequest.message || (!selectedRequest.type && "No reason provided.")}
              </p>
              {selectedRequest.submittedAt && Boolean(selectedRequest.photos?.length) && (
                <p className="flex flex-wrap justify-between gap-x-3 gap-y-1 border-y border-dashed border-line py-2.5 text-xs text-muted-foreground">
                  <span>Submitted</span>
                  <time dateTime={selectedRequest.submittedAt}>{fmtDateTime(Date.parse(selectedRequest.submittedAt))}</time>
                </p>
              )}
              {Boolean(selectedRequest.photos?.length) && (
                <div className="flex flex-wrap gap-2">
                  {selectedRequest.photos?.map((photo, index, photos) => (
                    <button
                      key={photo.id}
                      type="button"
                      aria-label={`View ${photo.label || `photo ${index + 1}`}`}
                      onClick={() => openViewer(photos, index)}
                      className="grid h-11 w-25 cursor-zoom-in place-items-center overflow-hidden rounded-lg border border-line bg-elev/40 text-muted-foreground transition-colors hover:border-fg/30 focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {photo.src ? (
                        <img src={photo.src} alt="" loading="lazy" className="size-full object-cover" />
                      ) : (
                        <Camera size={20} aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </details>

            {selectedRequest.decisionNote && (
              <div className="rounded-xl border border-line bg-elev/35 px-3.5 py-3">
                <h3 className="text-xs font-semibold text-foreground">Warehouse decision note</h3>
                <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed text-muted-foreground">
                  {selectedRequest.decisionNote}
                </p>
              </div>
            )}
            {selectedRequest.status === "Waiting for checking" && (
              <p className="-mx-5 border-t border-line px-5 py-2.5 text-center text-xs text-muted-foreground">
                You'll be notified once this request is reviewed.
              </p>
            )}
          </div>
        )}
      </Modal>
      {viewerPhotos && (
        <ReferencePhotoViewer
          photos={viewerPhotos}
          index={viewerIndex}
          onIndexChange={setViewerIndex}
          onClose={closeViewer}
        />
      )}
    </>
  )
}

function PageTitle({
  eyebrow,
  title,
  description,
}: {
  eyebrow?: string
  title: string
  description: string
}) {
  return (
    <div className="page-heading">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1 className="sr-only">{title}</h1>
        <p className="mt-1">{description}</p>
      </div>
    </div>
  )
}
