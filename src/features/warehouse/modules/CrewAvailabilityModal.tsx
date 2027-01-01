import { useMemo, useState } from "react"
import { ChevronDown, ChevronLeft, ChevronRight, Search } from "lucide-react"
import { fieldCls } from "../../../components/admin/AdminKit"
import Modal from "../../../components/overlay/Modal"
import Dropdown from "../../../components/ui/Dropdown"
import { Badge, Button, Input, cx } from "../../../components/ui/ui"
import type { OperationsStoreState } from "../../../operations/store"
import {
  formatManilaShortDate,
  getCrewBookingsForRange,
  getInitials,
  getManilaTodayKey,
  getValidApprovedLeaves,
} from "./crewSchedulingUtils"

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
const monthArrowClass =
  "grid w-10 shrink-0 place-items-center text-foreground transition-colors hover:bg-elev focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"

function buildMonthGrid(year: number, monthIndex: number): string[] {
  const first = new Date(Date.UTC(year, monthIndex, 1, 12))
  const dayOfWeek = (first.getUTCDay() + 6) % 7 // Mon=0..Sun=6
  const daysInMonth = new Date(
    Date.UTC(year, monthIndex + 1, 0, 12),
  ).getUTCDate()
  const totalCells = Math.ceil((dayOfWeek + daysInMonth) / 7) * 7
  const cells: string[] = []
  for (let i = 0; i < totalCells; i++) {
    const dayNum = i - dayOfWeek + 1
    const d = new Date(Date.UTC(year, monthIndex, dayNum, 12))
    const key = d.toISOString().slice(0, 10)
    cells.push(key)
  }
  return cells
}

export default function CrewAvailabilityModal({
  open,
  onClose,
  state,
  availableCrew,
  initialDate,
}: {
  open: boolean
  onClose: () => void
  state: OperationsStoreState
  availableCrew: ReadonlyArray<{
    id?: string
    email: string
    name: string
  }>
  initialDate?: string
}) {
  const todayKey = getManilaTodayKey()
  const seedDate =
    initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate)
      ? initialDate
      : todayKey
  const [cursorYear, setCursorYear] = useState(() =>
    Number(seedDate.slice(0, 4)),
  )
  const [cursorMonth, setCursorMonth] = useState(
    () => Number(seedDate.slice(5, 7)) - 1,
  )
  const [rangeStart, setRangeStart] = useState(seedDate)
  const [rangeEnd, setRangeEnd] = useState(seedDate)
  const [selectingEnd, setSelectingEnd] = useState(false)
  const [search, setSearch] = useState("")
  const [focusedCrewEmail, setFocusedCrewEmail] = useState<string | null>(null)

  const currentMonthPrefix = `${cursorYear}-${String(cursorMonth + 1).padStart(2, "0")}`
  const crewRefs = useMemo(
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
  const gridDays = useMemo(
    () => buildMonthGrid(cursorYear, cursorMonth),
    [cursorYear, cursorMonth],
  )

  const dayAvailabilityMap = useMemo(() => {
    const map = new Map<string, {
      bookedCount: number
      bookedEmails: Set<string>
    }>()
    for (const dayKey of gridDays) {
      const bookings = getCrewBookingsForRange(
        state,
        dayKey,
        dayKey,
        undefined,
        approvedLeaves,
      )
      map.set(dayKey, {
        bookedCount: bookings.size,
        bookedEmails: new Set(bookings.keys()),
      })
    }
    return map
  }, [approvedLeaves, gridDays, state])

  const effectiveStart = rangeStart <= rangeEnd ? rangeStart : rangeEnd
  const effectiveEnd = rangeStart <= rangeEnd ? rangeEnd : rangeStart

  const rangeBookings = useMemo(
    () =>
      getCrewBookingsForRange(
        state,
        effectiveStart,
        effectiveEnd,
        undefined,
        approvedLeaves,
      ),
    [approvedLeaves, effectiveEnd, effectiveStart, state],
  )

  const filteredCrew = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return availableCrew
    return availableCrew.filter(
      (c) =>
        c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q),
    )
  }, [availableCrew, search])

  const freeCrew = filteredCrew.filter(
    (c) => !rangeBookings.has(c.email.trim().toLowerCase()),
  )
  const bookedCrew = filteredCrew.filter((c) =>
    rangeBookings.has(c.email.trim().toLowerCase()),
  )

  const monthOptions = useMemo(
    () =>
      Array.from({ length: 12 }, (_, idx) => ({
        value: String(idx),
        label: new Date(Date.UTC(2026, idx, 15)).toLocaleDateString("en-US", {
          month: "long",
        }),
      })),
    [],
  )

  const yearOptions = useMemo(() => {
    const currentYear = Number(todayKey.slice(0, 4))
    const firstYear = Math.min(currentYear, cursorYear) - 4
    const lastYear = Math.max(currentYear + 20, cursorYear + 4)
    return Array.from(
      { length: lastYear - firstYear + 1 },
      (_, index) => String(firstYear + index),
    )
  }, [cursorYear, todayKey])

  const handleDayClick = (dayKey: string) => {
    if (!selectingEnd) {
      setRangeStart(dayKey)
      setRangeEnd(dayKey)
      setSelectingEnd(true)
    } else {
      setRangeEnd(dayKey)
      setSelectingEnd(false)
    }
  }

  const showMonth = (year: number, month: number) => {
    const first = new Date(Date.UTC(year, month, 1))
    setCursorYear(first.getUTCFullYear())
    setCursorMonth(first.getUTCMonth())
    // Keep an in-progress range anchored when choosing an end in another month.
    if (selectingEnd) return
    const key = first.toISOString().slice(0, 10)
    const day = key.slice(0, 7) === seedDate.slice(0, 7) ? seedDate : key
    setRangeStart(day)
    setRangeEnd(day)
  }

  const stepMonth = (delta: number) => showMonth(cursorYear, cursorMonth + delta)

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Crew Availability"
      panelClassName="max-w-[960px]! pb-3! lg:flex lg:h-[760px] lg:flex-col"
    >
      <div className="space-y-4 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
        <div className="-mx-6 shrink-0 border-b border-line px-6 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex h-10 w-[218px] max-w-full rounded-md border border-line bg-field">
              <button
                type="button"
                aria-label="Previous month"
                onClick={() => stepMonth(-1)}
                className={cx(monthArrowClass, "rounded-l-md border-r border-line")}
              >
                <ChevronLeft size={15} aria-hidden="true" />
              </button>
              <Dropdown
                aria-label="Select month"
                value={String(cursorMonth)}
                onChange={(e) => showMonth(cursorYear, Number(e.target.value))}
                className="min-w-0 flex-1 bg-transparent px-2 text-center! text-xs font-medium hover:bg-elev focus-visible:ring-inset"
              >
                {monthOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Dropdown>
              <button
                type="button"
                aria-label="Next month"
                onClick={() => stepMonth(1)}
                className={cx(monthArrowClass, "rounded-r-md border-l border-line")}
              >
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>
            <div className="relative w-24">
              <Dropdown
                aria-label="Select year"
                value={String(cursorYear)}
                onChange={(e) => showMonth(Number(e.target.value), cursorMonth)}
                className={cx(
                  fieldCls,
                  "filter-control appearance-none px-2.5! pr-8! text-xs!",
                )}
              >
                {yearOptions.map((year) => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
              </Dropdown>
              <ChevronDown
                size={14}
                aria-hidden
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
              />
            </div>
            <Button
              variant="outline"
              className="h-10 px-3 text-xs"
              onClick={() => {
                setCursorYear(Number(todayKey.slice(0, 4)))
                setCursorMonth(Number(todayKey.slice(5, 7)) - 1)
                setRangeStart(todayKey)
                setRangeEnd(todayKey)
                setSelectingEnd(false)
              }}
            >
              Today
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:overflow-y-auto">
          {/* Calendar grid */}
          <div className="space-y-3 lg:flex lg:flex-col">
            <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {WEEKDAYS.map((wd) => (
                <div key={wd} className="py-1">
                  {wd}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1 lg:auto-rows-fr lg:flex-1">
              {gridDays.map((dayKey) => {
                const inMonth = dayKey.startsWith(currentMonthPrefix)
                const isToday = dayKey === todayKey
                const inRange =
                  dayKey >= effectiveStart && dayKey <= effectiveEnd
                const info = dayAvailabilityMap.get(dayKey)
                const total = availableCrew.length
                const booked = info?.bookedCount ?? 0
                const personBooked =
                  focusedCrewEmail !== null &&
                  info?.bookedEmails.has(focusedCrewEmail.toLowerCase())

                return (
                  <button
                    key={dayKey}
                    type="button"
                    onClick={() => handleDayClick(dayKey)}
                    className={cx(
                      "flex h-12 flex-col items-center justify-center gap-1 rounded-lg border text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:h-auto lg:min-h-12",
                      inMonth
                        ? "border-line bg-elev/40 text-foreground"
                        : "border-transparent bg-transparent text-muted-foreground/50",
                      inRange &&
                        "border-foreground/60 bg-accent/15 ring-1 ring-ring/40",
                      isToday && "font-semibold",
                      personBooked && "border-amber-500/60 bg-amber-500/15",
                    )}
                  >
                    <span>{Number(dayKey.slice(8, 10))}</span>
                    <span
                      className={cx(
                        "h-1.5 w-1.5 rounded-full",
                        booked === 0
                          ? "bg-emerald-500"
                          : total > 0 && booked >= total
                            ? "bg-rose-500"
                            : "bg-amber-500",
                      )}
                      aria-hidden
                    />
                  </button>
                )
              })}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                Everyone free
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                Some booked
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-rose-500" />
                Nobody free
              </span>
            </div>
          </div>

          {/* Right availability panel */}
          <div className="flex flex-col gap-3 rounded-xl border border-line bg-elev/30 p-4 lg:min-h-0">
            <div>
              <p className="text-sm font-semibold text-foreground">
                {effectiveStart === effectiveEnd
                  ? formatManilaShortDate(effectiveStart, true)
                  : `${formatManilaShortDate(effectiveStart)} – ${formatManilaShortDate(effectiveEnd)}`}
              </p>
              <p className="text-xs text-muted-foreground">
                {freeCrew.length} free, {bookedCrew.length} booked · Click two
                dates to check a range
              </p>
            </div>

            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search crew"
                aria-label="Search crew"
                className="pl-8"
              />
            </div>

            <div className="max-h-72 space-y-4 overflow-y-auto pr-1 lg:min-h-0 lg:max-h-none lg:flex-1">
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {effectiveStart === effectiveEnd
                    ? `Available (${freeCrew.length})`
                    : `Available for the whole period (${freeCrew.length})`}
                </p>
                {freeCrew.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No free crew matching filter.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {freeCrew.map((person) => {
                      const isFocused = focusedCrewEmail === person.email
                      return (
                        <button
                          key={person.email}
                          type="button"
                          onClick={() =>
                            setFocusedCrewEmail((prev) =>
                              prev === person.email ? null : person.email,
                            )
                          }
                          className={cx(
                            "flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
                            isFocused
                              ? "border-ring bg-card"
                              : "border-line/60 bg-card/60 hover:bg-card",
                          )}
                        >
                          <span className="flex items-center gap-2 font-medium text-foreground">
                            <span className="grid size-6 place-items-center rounded-full bg-elev text-[10px] font-semibold text-foreground">
                              {getInitials(person.name)}
                            </span>
                            {person.name}
                          </span>
                          <Badge tone="success">Free</Badge>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {effectiveStart === effectiveEnd
                    ? `Booked (${bookedCrew.length})`
                    : `Booked during the period (${bookedCrew.length})`}
                </p>
                {bookedCrew.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No bookings in this period.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {bookedCrew.map((person) => {
                      const entries =
                        rangeBookings.get(person.email.trim().toLowerCase()) ??
                        []
                      const isFocused = focusedCrewEmail === person.email
                      return (
                        <button
                          key={person.email}
                          type="button"
                          onClick={() =>
                            setFocusedCrewEmail((prev) =>
                              prev === person.email ? null : person.email,
                            )
                          }
                          className={cx(
                            "flex w-full flex-col gap-1 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
                            isFocused
                              ? "border-ring bg-card"
                              : "border-line/60 bg-card/60 hover:bg-card",
                          )}
                        >
                          <div className="flex items-center justify-between">
                            <span className="flex items-center gap-2 font-medium text-foreground">
                              <span className="grid size-6 place-items-center rounded-full bg-elev text-[10px] font-semibold text-foreground">
                                {getInitials(person.name)}
                              </span>
                              {person.name}
                            </span>
                            <Badge tone="warning">Booked</Badge>
                          </div>
                          {entries.map((b, i) => (
                            <span
                              key={`${b.eventId}-${i}`}
                              className="pl-8 text-[11px] text-muted-foreground"
                            >
                              {b.eventTitle} · {b.roleLabel} · {b.startDate}
                              {b.endDate !== b.startDate
                                ? ` – ${b.endDate}`
                                : ""}
                            </span>
                          ))}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="-mx-6 flex shrink-0 justify-end border-t border-line px-6 pt-3">
          <Button variant="solid" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  )
}
