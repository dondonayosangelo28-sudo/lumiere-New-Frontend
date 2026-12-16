import { createPortal } from "react-dom"
import { useEffect, useRef, useState } from "react"
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react"

type DateFieldProps = {
  id: string
  label: string
  value: string
  min: string
  onChange: (value: string) => void
  emptyHint?: string
  popoverTarget?: HTMLElement | null
}

const weekdayLabels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
const dateFieldOpenEvent = "lumiere:date-field-open"
const tomorrowKey = () => {
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  return toIsoDate(tomorrow)
}
const toIsoDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
const parseIsoDate = (value: string) => {
  const [year, month, day] = value.split("-").map(Number)
  return new Date(year, month - 1, day)
}
const formatDisplayDate = (value: string) =>
  value
    ? parseIsoDate(value).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : ""

export default function DateField({
  id,
  label,
  value,
  min,
  onChange,
  emptyHint,
  popoverTarget,
}: DateFieldProps) {
  const [open, setOpen] = useState(false)
  const [viewMonth, setViewMonth] = useState(() => new Date())
  const [pickerMinimum, setPickerMinimum] = useState(() => tomorrowKey())
  const containerRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const effectiveMin = min > pickerMinimum ? min : pickerMinimum

  useEffect(() => {
    if (!open) return
    if (!popoverTarget)
      containerRef.current?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      })
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node
      if (target instanceof Element && target.closest(".date-field-trigger"))
        return
      if (
        !containerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      )
        setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false)
    }
    const closeOnOtherPickerOpen = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) setOpen(false)
    }
    document.addEventListener("pointerdown", closeOnOutsidePointer)
    document.addEventListener("keydown", closeOnEscape)
    document.addEventListener(dateFieldOpenEvent, closeOnOtherPickerOpen)
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer)
      document.removeEventListener("keydown", closeOnEscape)
      document.removeEventListener(dateFieldOpenEvent, closeOnOtherPickerOpen)
    }
  }, [open])

  useEffect(() => {
    if (!open || !popoverTarget) return
    const keepPopoverVisible = () => {
      const popover = popoverRef.current
      const sheetBody = popover?.closest<HTMLElement>(".leave-sheet-body")
      if (!popover || !sheetBody) return
      const overflow =
        popover.getBoundingClientRect().bottom -
        sheetBody.getBoundingClientRect().bottom
      if (overflow > 0)
        sheetBody.scrollBy({ top: overflow + 12, behavior: "auto" })
    }
    const frame = window.requestAnimationFrame(keepPopoverVisible)
    const observer = new ResizeObserver(keepPopoverVisible)
    observer.observe(popoverTarget)
    if (popoverRef.current) observer.observe(popoverRef.current)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [open, popoverTarget])

  const openPicker = () => {
    document.dispatchEvent(new CustomEvent(dateFieldOpenEvent, { detail: id }))
    const currentEarliestDate = tomorrowKey()
    const validMin = min > currentEarliestDate ? min : currentEarliestDate
    const anchor = value >= validMin ? value : validMin
    setPickerMinimum(currentEarliestDate)
    if (value && value < currentEarliestDate) onChange("")
    setViewMonth(parseIsoDate(anchor))
    setOpen(true)
  }
  const select = (iso: string) => {
    if (iso < effectiveMin) return
    onChange(iso)
    setOpen(false)
  }

  const year = viewMonth.getFullYear()
  const month = viewMonth.getMonth()
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const leadingDays = (new Date(year, month, 1).getDay() + 6) % 7
  const monthTitle = viewMonth.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  })
  const popover = open && (
    <div
      className="date-popover"
      role="dialog"
      aria-label={`${label} calendar`}
      ref={popoverRef}
    >
      <div className="date-popover-head">
        <button
          type="button"
          className="icon-button"
          aria-label="Previous month"
          disabled={
            new Date(year, month - 1, 1) <
            new Date(
              parseIsoDate(effectiveMin).getFullYear(),
              parseIsoDate(effectiveMin).getMonth(),
              1,
            )
          }
          onClick={() => setViewMonth(new Date(year, month - 1, 1))}
        >
          <ChevronLeft size={16} />
        </button>
        <b>{monthTitle}</b>
        <button
          type="button"
          className="icon-button"
          aria-label="Next month"
          onClick={() => setViewMonth(new Date(year, month + 1, 1))}
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="date-popover-weekdays">
        {weekdayLabels.map((day) => (
          <span key={day}>{day}</span>
        ))}
      </div>
      <div className="date-popover-grid">
        {Array.from({ length: leadingDays }, (_, index) => (
          <span key={`blank-${index}`} />
        ))}
        {Array.from({ length: daysInMonth }, (_, index) => index + 1).map(
          (day) => {
            const iso = toIsoDate(new Date(year, month, day))
            const isSelected = iso === value
            const isBeforeMin = iso < effectiveMin
            return (
              <button
                key={iso}
                type="button"
                className={`date-day ${isSelected ? "date-day-selected" : ""}`}
                disabled={isBeforeMin}
                aria-disabled={isBeforeMin}
                aria-pressed={isBeforeMin ? undefined : isSelected}
                aria-label={formatDisplayDate(iso)}
                onClick={() => select(iso)}
              >
                {day}
              </button>
            )
          },
        )}
      </div>
    </div>
  )

  return (
    <div className="date-field" ref={containerRef}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <button
        id={id}
        type="button"
        className={`date-field-trigger ${value ? "" : "is-empty"}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openPicker())}
      >
        <span>{value ? formatDisplayDate(value) : "Select date"}</span>
        <CalendarDays size={16} aria-hidden="true" />
      </button>
      {!value && emptyHint && <p className="date-field-hint">{emptyHint}</p>}
      {popover &&
        (popoverTarget ? createPortal(popover, popoverTarget) : popover)}
    </div>
  )
}
