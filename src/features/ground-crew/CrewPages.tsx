import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  ArrowLeft,
  Bell,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ListChecks,
  LogOut,
  Package,
  Search,
  Settings,
  X,
  Users,
} from "lucide-react"
import type { HomeAsset } from "./home-production"
import VenueDetails from "./VenueDetails"
import {
  TodaySection,
  type PersonalAttendanceItem,
  type PersonalStatus,
  type TodayGroup,
  type TodayRow,
} from "./today-section"
import { shortDate } from "./schedule-dates"
import type { EventData, Stage } from "./events"
import type { OpsActor } from "../../operations/store"
import { initials } from "../../components/layout/Shell"
import Modal from "../../components/overlay/Modal"
import { Badge, Button, Card, PageHeader, StatCard } from "../../components/ui/ui"
import { Hero } from "../../components/dashboard/WelcomeHero"
type Origin = "Home" | "Events"
type UpdateItem = {
  id: string
  notificationId?: string
  eventId?: string
  title: string
  role: string
  venue: string
  address: string
  eventDate: string
  time: string
}

function AssignmentCard({ update, onOpen }: { update: UpdateItem; onOpen: () => void }) {
  return (
    <article className="assignment-card flat-card mt-3.5">
      <button type="button" onClick={onOpen} className="flat-row work-row">
        <span className="flat-icon">
          <Users size={18} aria-hidden />
        </span>
        <span className="flat-row-main">
          <span className="flex items-baseline justify-between gap-2">
            <b>{update.title}</b>
            <span className="shrink-0 text-[12px] text-muted-foreground">{update.time}</span>
          </span>
          <small>{update.role}</small>
        </span>
      </button>
      <div className="mx-4 flex items-start justify-between gap-3 border-t border-edge py-2.5">
        <VenueDetails venue={update.venue} address={update.address} />
        <span className="work-status" data-tone="done">{update.eventDate}</span>
      </div>
    </article>
  )
}
type SheetName = "settings" | "password"
function PageTitle({
  eyebrow,
  title,
  description,
  className,
  hideTitle = false,
}: {
  eyebrow?: string
  title: string
  description?: string
  className?: string
  hideTitle?: boolean
}) {
  return (
    <div className={className ? `page-heading ${className}` : "page-heading"}>
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1 className={hideTitle ? "sr-only" : undefined}>{title}</h1>
        {description && (
          <p className={hideTitle && eyebrow ? "mt-1" : undefined}>
            {description}
          </p>
        )}
      </div>
    </div>
  )
}
type SearchProps = {
  searchQuery: string
  setSearchQuery: (value: string) => void
  origin: Origin
  searchEvents: { event: EventData; index: number }[]
  productionAssets: HomeAsset[]
  stages: Stage[]
  stageNames: Record<Stage, string>
  lockFor: (eventIndex: number, stage: Stage) => string | null
  openEvent: (eventIndex: number) => void
  openAsset: (assetId: string, eventIndex: number, origin: Origin) => void
  openStage: (eventIndex: number, stage: Stage, origin: Origin) => void
}
type SearchResult = {
  name: string
  subline: string
  kind: "Event" | "Asset" | "Stage"
  locked: boolean
  open: () => void
}
function SearchField({
  searchQuery,
  setSearchQuery,
  origin,
  searchEvents,
  productionAssets,
  stages,
  stageNames,
  lockFor,
  openEvent,
  openAsset,
  openStage,
}: SearchProps) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const [listOpen, setListOpen] = useState(false)
  const results: SearchResult[] = []
  searchEvents.forEach(({ event, index }) => {
    results.push({
      name: event.name,
      subline: `${event.name} · Event`,
      kind: "Event",
      locked: false,
      open: () => openEvent(index),
    })
    if (event.production)
      productionAssets
        .filter((asset) => asset.eventIndex === index)
        .forEach((asset) =>
          results.push({
            name: asset.name,
            subline: `${event.name} · Asset`,
            kind: "Asset",
            locked: false,
            open: () => openAsset(asset.id, index, origin),
          }),
        )
    if (event.onsite)
      stages.forEach((stage) =>
        results.push({
          name: stageNames[stage],
          subline: `${event.name} · Stage`,
          kind: "Stage",
          locked: Boolean(lockFor(index, stage)),
          open: () => openStage(index, stage, origin),
        }),
      )
  })
  const matches = searchQuery.trim()
    ? results
      .filter((result) =>
        result.name
          .toLocaleLowerCase()
          .includes(searchQuery.trim().toLocaleLowerCase()),
      )
      .slice(0, 6)
    : []
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (
        wrapperRef.current &&
        !wrapperRef.current.contains(event.target as Node)
      )
        setListOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && listOpen) setListOpen(false)
    }
    document.addEventListener("pointerdown", dismiss)
    document.addEventListener("keydown", escape)
    return () => {
      document.removeEventListener("pointerdown", dismiss)
      document.removeEventListener("keydown", escape)
    }
  }, [listOpen])
  return (
    <div className="search-wrap" ref={wrapperRef}>
      <label className="search-field">
        <Search size={16} className="search-icon" aria-hidden="true" />
        <input
          value={searchQuery}
          onFocus={() => setListOpen(true)}
          onChange={(event) => {
            setSearchQuery(event.target.value)
            setListOpen(true)
          }}
          placeholder="Search events, assets, stages"
          aria-label="Search events, assets, stages"
          aria-expanded={Boolean(listOpen && searchQuery.trim())}
          aria-controls="search-results"
        />
        {searchQuery && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              setSearchQuery("")
              setListOpen(false)
            }}
          >
            <X size={16} />
          </button>
        )}
      </label>
      {listOpen && searchQuery.trim() && (
        <div className="search-results" id="search-results" role="listbox">
          {matches.length ? (
            matches.map((result, index) => (
              <button
                type="button"
                role="option"
                aria-selected="false"
                key={`${result.kind}-${result.name}-${index}`}
                className="search-result"
                disabled={result.locked}
                onClick={() => {
                  setSearchQuery("")
                  setListOpen(false)
                  result.open()
                }}
              >
                <span className="search-result-icon" aria-hidden="true">
                  {result.kind === "Event" ? (
                    <CalendarDays size={16} />
                  ) : result.kind === "Asset" ? (
                    <Package size={16} />
                  ) : (
                    <ListChecks size={16} />
                  )}
                </span>
                <span className="search-result-copy">
                  <span>{result.name}</span>
                  <small>{result.subline}</small>
                </span>
                <ChevronRight size={16} className="search-result-chevron" />
              </button>
            ))
          ) : (
            <p className="search-no-results">No results</p>
          )}
        </div>
      )}
    </div>
  )
}

export function HomeView({
  firstName,
  assignedCount,
  openTaskCount,
  groups,
  attendanceRows,
  personalStatuses,
  personalAttendanceItems,
  updates,
  unreadCount,
  notificationsOn,
  onOpenNotifications,
  onMarkUpdateRead,
  ...searchProps
}: {
  firstName: string
  assignedCount: number
  openTaskCount: number
  groups: TodayGroup[]
  attendanceRows: TodayRow[]
  personalStatuses: PersonalStatus[]
  personalAttendanceItems?: PersonalAttendanceItem[]
  updates: UpdateItem[]
  unreadCount: number
  notificationsOn: boolean
  onOpenNotifications: () => void
  onMarkUpdateRead?: (id: string) => void
} & SearchProps) {
  const hasTodayWork =
    groups.length > 0 || attendanceRows.length > 0 || personalStatuses.length > 0
  const openUpdateCard = (update: UpdateItem) => {
    if (update.notificationId) onMarkUpdateRead?.(update.notificationId)
    const matchIndex = update.eventId
      ? searchProps.searchEvents.findIndex(
        (entry) => entry.event.id === update.eventId,
      )
      : -1
    if (matchIndex >= 0) searchProps.openEvent(matchIndex)
    else onOpenNotifications()
  }
  const assignmentCards = updates.map((update) => (
    <AssignmentCard key={update.id} update={update} onOpen={() => openUpdateCard(update)} />
  ))

  return (
    <>
      <div className="hidden lg:block space-y-6">
        <PageHeader
          crumbs={["Home"]}
          title="Home"
          subtitle="Here’s what’s happening with your events today."
        />
        <Hero
          name={firstName}
          subtitle="Here’s what’s happening with your events today."
        />

        <div className="grid grid-cols-3 gap-4">
          <StatCard
            icon={CalendarDays}
            title="Events"
            value={assignedCount}
            showHandle={false}
            aligned
          />
          <StatCard
            icon={ListChecks}
            title="Tasks"
            value={openTaskCount}
            showHandle={false}
            aligned
          />
          <button
            type="button"
            onClick={onOpenNotifications}
            className="block w-full rounded-xl text-left transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
          >
            <StatCard
              icon={Bell}
              title="Updates"
              value={unreadCount}
              showHandle={false}
              aligned
              trendContent={
                notificationsOn && unreadCount > 0 ? (
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-foreground">
                    <span className="size-2 rounded-full bg-[#d8754c]" />
                    Unread
                  </span>
                ) : undefined
              }
            />
          </button>
        </div>

        <SearchField {...searchProps} />

        <Card className="p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[16px] font-semibold text-foreground">
                Today’s assignments
              </h2>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                Attendance, production tasks, and dispatch stages scheduled for today.
              </p>
            </div>
          </div>
          {!hasTodayWork && updates.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-edge bg-elev/30 px-6 py-10 text-center">
              <CalendarDays
                size={24}
                className="mb-2 text-muted-foreground"
                aria-hidden="true"
              />
              <p className="text-[14px] font-semibold text-foreground">
                Nothing assigned today
              </p>
              <p className="mt-1 text-[13px] text-muted-foreground">
                You have no active shifts or event stages scheduled for today.
              </p>
            </div>
          ) : (
            hasTodayWork && (
              <TodaySection
                groups={groups}
                personalStatuses={personalStatuses}
                personalAttendanceItems={personalAttendanceItems}
                attendanceRows={attendanceRows}
                hasScheduledAssignments={updates.length > 0}
              />
            )
          )}
        </Card>

        {assignmentCards}
      </div>

      <div className="lg:hidden">
        <div className="mb-4">
          <Hero name={firstName} mobileCompact />
        </div>
        <SearchField {...searchProps} />
        <section className="summary-list" aria-label="Summary">
          <SummaryCard
            label="Events"
            value={String(assignedCount)}
            icon={<CalendarDays />}
          />
          <SummaryCard
            label="Tasks"
            value={String(openTaskCount)}
            icon={<ListChecks />}
          />
          <SummaryCard
            label="Updates"
            value={String(unreadCount)}
            icon={<Bell />}
            hasUnread={notificationsOn && unreadCount > 0}
            onClick={onOpenNotifications}
          />
        </section>
        <TodaySection
          groups={groups}
          personalStatuses={personalStatuses}
          personalAttendanceItems={personalAttendanceItems}
          attendanceRows={attendanceRows}
          hasScheduledAssignments={updates.length > 0}
        />
        {assignmentCards}
      </div>
    </>
  )
}

function SummaryCard({
  label,
  value,
  icon,
  hasUnread = false,
  onClick,
}: {
  label: string
  value: string
  icon: React.ReactNode
  hasUnread?: boolean
  onClick?: () => void
}) {
  const content = (
    <>
      <span className="summary-card-top">
        <span className="summary-card-value">{value}</span>
        <span className="summary-card-meta">
          {hasUnread && (
            <>
              <span className="summary-card-dot" aria-hidden="true" />
              <span className="sr-only">Unread</span>
            </>
          )}
          <span className="summary-card-icon" aria-hidden="true">
            {icon}
          </span>
        </span>
      </span>
      <span className="summary-card-label">{label}</span>
    </>
  )
  return onClick ? (
    <button
      type="button"
      className="summary-card summary-card-action"
      onClick={onClick}
    >
      {content}
    </button>
  ) : (
    <div className="summary-card">{content}</div>
  )
}
const EVENT_PREFIX_STOPWORDS = new Set([
  "birthday",
  "bday",
  "wedding",
  "debut",
  "anniversary",
  "party",
  "celebration",
  "event",
  "gala",
  "reception",
  "shower",
  "baptism",
  "christening",
  "corporate",
  "launch",
  "dinner",
  "of",
  "for",
  "the",
  "and",
  "&",
])

function eventInitials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ""))
    .filter(Boolean)
  const meaningful = words.filter(
    (w) =>
      !/^\d+(st|nd|rd|th)?$/i.test(w) &&
      !EVENT_PREFIX_STOPWORDS.has(w.toLowerCase()),
  )
  if (meaningful.length >= 2) {
    return `${meaningful[0][0]}${meaningful[1][0]}`.toUpperCase()
  }
  if (meaningful.length === 1) {
    return meaningful[0].slice(0, 2).toUpperCase()
  }
  const letters = name.replace(/[^a-zA-Z]/g, "")
  if (letters.length >= 2) return letters.slice(0, 2).toUpperCase()
  return (words[0]?.slice(0, 2) || "EV").toUpperCase()
}

function formatTimeNoWrap(time: string): string {
  return time.replace(/\s+(AM|PM)\b/gi, (_, meridiem) => `\u00A0${meridiem}`)
}

function EventCard({
  event,
  onClick,
  showOnsiteDetails,
  variant = "default",
}: {
  event: EventData
  onClick: () => void
  showOnsiteDetails: boolean
  variant?: "default" | "events"
}) {
  if (variant === "events") {
    const typeParts = event.type.split(" · ")
    const themeName = typeParts[0] ?? event.type
    const orderId = typeParts.slice(1).join(" · ")
    const datePrefix = event.date.startsWith("Today")
      ? "Today, "
      : event.date.startsWith("Tomorrow")
        ? "Tomorrow, "
        : ""
    const baseDate = event.dateKey ? `${datePrefix}${shortDate(event.dateKey)}` : event.date
    const dateLine =
      showOnsiteDetails && event.dispatchDate
        ? `${baseDate} · Dispatch ${shortDate(event.dispatchDate)}`
        : baseDate
    const dotClass =
      event.status === "In progress"
        ? "gc-status-dot is-progress"
        : event.status === "Complete" || event.status === "Closed"
          ? "gc-status-dot is-complete"
          : "gc-status-dot"
    return (
      <button
        type="button"
        className="gc-event-card"
        onClick={onClick}
      >
        <span className="gc-event-card-top">
          <span className="gc-event-avatar" aria-hidden="true">
            {eventInitials(event.name)}
          </span>
          <span className="gc-event-copy">
            <span className="gc-event-eyebrow">
              {themeName}
              {orderId && (
                <>
                  {" · "}
                  <span className="gc-event-order-id">{orderId}</span>
                </>
              )}
            </span>
            <span className="gc-event-title">{event.name}</span>
            <span className="gc-event-schedule">
              <span>{dateLine}</span>
              {showOnsiteDetails && event.time && (
                <span>{formatTimeNoWrap(event.time)}</span>
              )}
            </span>
          </span>
          <ChevronRight
            className="gc-event-chevron"
            size={16}
            aria-hidden="true"
          />
        </span>
        <span className="gc-progress-block">
          <span
            className="gc-progress-track"
            role="progressbar"
            aria-valuenow={event.progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Event progress"
          >
            <span
              className="gc-progress-fill"
              style={{ width: `${event.progress}%` }}
            />
          </span>
          <span className="gc-progress-footer">
            <span className="gc-status-label">
              <span className={dotClass} aria-hidden="true" />
              {event.status}
            </span>
            <span
              className={
                event.progress === 0
                  ? "gc-progress-pct is-zero"
                  : "gc-progress-pct"
              }
            >
              {event.progress}%
            </span>
          </span>
        </span>
      </button>
    )
  }

  const initials = event.name
    .split(" ")
    .map((part) => part[0])
    .slice(0, 2)
    .join("")
  return (
    <button
      type="button"
      className="event-tile-card event-list-card"
      onClick={onClick}
    >
      <span className="event-tile" aria-hidden="true">
        <span>{initials}</span>
      </span>
      <span className="event-tile-main">
        <span className="event-tile-kicker">{event.type}</span>
        <span className="event-tile-title">{event.name}</span>
        <span className="event-tile-meta">
          <span className="event-date-full">
            {showOnsiteDetails
              ? `${event.date} · Dispatch ${shortDate(event.dispatchDate)} · ${event.time}`
              : event.date}
          </span>
          <span className="event-date-short">
            {event.dateKey &&
              `${event.date.startsWith("Today")
                ? "Today, "
                : event.date.startsWith("Tomorrow")
                  ? "Tomorrow, "
                  : ""
              }${shortDate(event.dateKey)}${showOnsiteDetails
                ? ` · Dispatch ${shortDate(event.dispatchDate)} · ${event.time}`
                : ""
              }`}
          </span>
        </span>
      </span>
      <ChevronRight
        className="home-chevron event-tile-chevron"
        size={16}
        aria-hidden="true"
      />
      <span className="event-tile-progress">
        <span className="progress-line">
          <span style={{ width: `${event.progress}%` }} />
        </span>
        <span className="event-tile-progress-info">
          <span className="event-tile-status">
            <span className="live-dot" aria-hidden="true" />
            {event.status}
          </span>
          <b>{event.progress}%</b>
        </span>
      </span>
    </button>
  )
}
export function EventsView({
  assignedEvents,
  todayKey,
  filter,
  setFilter,
  onOpen,
  ...searchProps
}: {
  assignedEvents: { event: EventData; index: number }[]
  todayKey: string
  filter: string
  setFilter: (value: string) => void
  onOpen: (index: number) => void
} & Omit<SearchProps, "openEvent">) {
  const shown = assignedEvents.filter(
    ({ event }) =>
      filter === "All" ||
      (filter === "Today"
        ? event.dateKey === todayKey
        : event.dateKey > todayKey),
  )
  const counts: Record<string, number> = {
    All: assignedEvents.length,
    Today: assignedEvents.filter(({ event }) => event.dateKey === todayKey).length,
    Upcoming: assignedEvents.filter(({ event }) => event.dateKey > todayKey).length,
  }
  return (
    <div className="gc-events-screen">
      <div className="hidden lg:block">
        <PageHeader
          crumbs={["Assigned events"]}
          title="Assigned events"
          subtitle="Events assigned to you and your crew."
        />
      </div>
      <div className="lg:hidden">
        <PageTitle
          hideTitle
          title="Assigned events"
          description="Events assigned to you and your crew."
        />
      </div>
      <SearchField {...searchProps} openEvent={onOpen} />
      <div
        className="gc-segmented-filter"
        role="group"
        aria-label="Filter assigned events"
      >
        {["All", "Today", "Upcoming"].map((item) => {
          const active = filter === item
          return (
            <button
              key={item}
              type="button"
              className={active ? "gc-seg-btn selected" : "gc-seg-btn"}
              aria-pressed={active}
              onClick={() => setFilter(item)}
            >
              <span>{item}</span>
              <span className="gc-seg-count">{counts[item]}</span>
            </button>
          )
        })}
      </div>
      <div className="event-list">
        {!shown.length && (
          <div className="gc-events-empty">
            {filter === "Today"
              ? "No events scheduled for today."
              : "No assigned events for this filter."}
          </div>
        )}
        {shown.map(({ event, index }) => (
          <EventCard
            key={event.id}
            event={event}
            showOnsiteDetails={event.onsite}
            variant="events"
            onClick={() => onOpen(index)}
          />
        ))}
      </div>
    </div>
  )
}

export function EventPage({
  event,
  onBack,
  children,
}: {
  event: EventData
  onBack: () => void
  children: ReactNode
}) {
  const typeParts = event.type.split(" · ")
  const themeName = typeParts[0] ?? event.type
  const orderId = typeParts.slice(1).join(" · ")
  const dotClass =
    event.status === "In progress"
      ? "gc-detail-status-dot is-progress"
      : event.status === "Complete" || event.status === "Closed"
        ? "gc-detail-status-dot is-done"
        : "gc-detail-status-dot"
  const scheduleParts: string[] = []
  const baseDate = event.dateKey
    ? `${event.date.startsWith("Today")
        ? "Today, "
        : event.date.startsWith("Tomorrow")
          ? "Tomorrow, "
          : ""
      }${shortDate(event.dateKey)}`
    : event.date
  if (baseDate) scheduleParts.push(baseDate)
  if (event.onsite && event.dispatchDate) {
    scheduleParts.push(`Dispatch ${shortDate(event.dispatchDate)}`)
  }
  if (event.onsite && event.time) {
    scheduleParts.push(formatTimeNoWrap(event.time))
  }
  return (
    <div className="event-page">
      <button
        type="button"
        className="back-link event-page-back gc-detail-back"
        onClick={onBack}
      >
        <ChevronLeft size={20} strokeWidth={2.4} aria-hidden="true" />
        <span>Assigned events</span>
      </button>
      <header className="event-page-header gc-detail-header">
        <div className="gc-detail-eyebrow">
          <span>{themeName}</span>
          {orderId && (
            <>
              {" · "}
              <span className="gc-detail-order-id">{orderId}</span>
            </>
          )}
        </div>
        <h1>{event.name}</h1>
        <p>{scheduleParts.join(" · ")}</p>
      </header>
      <section
        className="gc-detail-card gc-summary-card"
        aria-label="Event summary and progress"
      >
        <div className="gc-summary-progress-block">
          <div className="gc-summary-progress-header">
            <span className="gc-summary-status">
              <span className={dotClass} aria-hidden="true" />
              {event.status}
            </span>
            <span className="gc-summary-pct">{event.progress}%</span>
          </div>
          <div
            className="gc-summary-track"
            role="progressbar"
            aria-valuenow={event.progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Event progress"
          >
            <div
              className="gc-summary-fill"
              style={{ width: `${event.progress}%` }}
            />
          </div>
        </div>
        <div className="gc-summary-divider" aria-hidden="true" />
        <dl className="gc-summary-meta-grid">
          <div className="gc-summary-meta-item">
            <dt>Role</dt>
            <dd>{event.roleLabel}</dd>
          </div>
          {(event.onsite || event.venueName) && (
            <div className="gc-summary-meta-item">
              <dt>Venue</dt>
              <dd>{event.venueName || event.venue}</dd>
            </div>
          )}
        </dl>
      </section>
      {children}
    </div>
  )
}

export function MoreView({
  actor,
  onLogout,
  onOpenSheet,
}: {
  actor: OpsActor
  onLogout: () => void
  onOpenSheet: (sheet: SheetName) => void
}) {
  const [help, setHelp] = useState(false)
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false)
  const logoutActionsRef = useRef<HTMLDivElement>(null)
  const logoutSubmittedRef = useRef(false)
  useEffect(() => {
    if (!logoutConfirmOpen) return
    logoutActionsRef.current
      ?.querySelector<HTMLButtonElement>('[data-cancel-logout]')
      ?.focus({ preventScroll: true })
  }, [logoutConfirmOpen])
  const openLogoutConfirm = () => {
    logoutSubmittedRef.current = false
    setLogoutConfirmOpen(true)
  }
  const confirmLogout = () => {
    if (logoutSubmittedRef.current) return
    logoutSubmittedRef.current = true
    setLogoutConfirmOpen(false)
    onLogout()
  }
  return (
    <div className="profile-page">
      <Modal compact title="Help & support" open={help} onClose={() => setHelp(false)}>
        <p className="text-sm font-normal text-muted-foreground">
          Open Events to check your assignments. Contact your team lead for task
          changes or Warehouse Operations for schedule and leave questions.
        </p>
      </Modal>
      <Modal
        compact
        title="Log out of Lumière?"
        open={logoutConfirmOpen}
        onClose={() => setLogoutConfirmOpen(false)}
      >
        <p className="text-sm text-muted-foreground">
          You will need to sign back in to access your Ground Crew assignments.
        </p>
        <div ref={logoutActionsRef} className="mt-5 flex justify-end gap-2">
          <Button
            data-cancel-logout=""
            type="button"
            variant="outline"
            onClick={() => setLogoutConfirmOpen(false)}
          >
            Cancel
          </Button>
          <Button type="button" variant="danger" onClick={confirmLogout}>
            Log out
          </Button>
        </div>
      </Modal>
      <div className="hidden lg:block">
        <PageHeader
          crumbs={["Profile"]}
          title="Profile"
          subtitle="Your contact details, preferences, and support."
        />
        <div className="grid grid-cols-[minmax(280px,340px)_minmax(0,1fr)] items-start gap-6">
          <Card className="flex flex-col items-center p-6 text-center">
            <div className="avatar large-avatar">{initials(actor.name)}</div>
            <h2 className="mt-4 text-[18px] font-semibold text-foreground">
              {actor.name}
            </h2>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {actor.email}
            </p>
            <div className="mt-3">
              <Badge tone="neutral">{actor.role}</Badge>
            </div>
          </Card>
          <div className="space-y-6">
            <Card className="p-6">
              <h2 className="text-[16px] font-semibold text-foreground">
                Account
              </h2>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                Your signed-in identity and password settings.
              </p>
              <div className="mt-4 divide-y divide-edge rounded-xl border border-edge bg-transparent">
                <div className="flex items-center justify-between gap-4 px-4 py-3.5 text-[14px]">
                  <span className="text-muted-foreground">Name</span>
                  <span className="font-medium text-foreground">{actor.name}</span>
                </div>
                <div className="flex items-center justify-between gap-4 px-4 py-3.5 text-[14px]">
                  <span className="text-muted-foreground">Email</span>
                  <span className="font-medium text-foreground">{actor.email}</span>
                </div>
                <div className="flex items-center justify-between gap-4 px-4 py-3.5 text-[14px]">
                  <span className="text-muted-foreground">Password</span>
                  <div className="flex items-center gap-3">
                    <span className="text-muted-foreground">••••••••</span>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-[13px] font-medium text-foreground hover:underline"
                      onClick={() => onOpenSheet("password")}
                    >
                      Change <ChevronRight size={15} />
                    </button>
                  </div>
                </div>
              </div>
            </Card>
            <Card className="p-6">
              <h2 className="text-[16px] font-semibold text-foreground">
                Preferences &amp; support
              </h2>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                Notifications, help resources, and session actions.
              </p>
              <div className="mt-4 divide-y divide-edge rounded-xl border border-edge bg-transparent">
                <button
                  type="button"
                  onClick={() => onOpenSheet("settings")}
                  className="flex w-full items-center gap-3 px-4 py-3.5 text-left text-[14px] text-foreground transition-colors hover:bg-elev/40"
                >
                  <Settings size={17} className="text-muted-foreground" />
                  <span className="flex-1 font-medium">Settings</span>
                  <ChevronRight size={16} className="text-muted-foreground" />
                </button>
                <button
                  type="button"
                  onClick={() => setHelp(true)}
                  className="flex w-full items-center gap-3 px-4 py-3.5 text-left text-[14px] text-foreground transition-colors hover:bg-elev/40"
                >
                  <CircleHelp size={17} className="text-muted-foreground" />
                  <span className="flex-1 font-medium">Help &amp; support</span>
                  <ChevronRight size={16} className="text-muted-foreground" />
                </button>
                <button
                  type="button"
                  onClick={openLogoutConfirm}
                  className="flex w-full items-center gap-3 px-4 py-3.5 text-left text-[14px] text-foreground transition-colors hover:bg-elev/40"
                >
                  <LogOut size={17} className="text-muted-foreground" />
                  <span className="flex-1 font-medium">Log out</span>
                  <ChevronRight size={16} className="text-muted-foreground" />
                </button>
              </div>
            </Card>
          </div>
        </div>
      </div>

      <div className="lg:hidden profile-mobile-page">
        <PageTitle
          hideTitle
          title="Profile"
          description="Your contact details, preferences, and support."
        />
        <div className="profile-view">
          <div className="profile-header">
            <div className="avatar large-avatar">{initials(actor.name)}</div>
            <h2>{actor.name}</h2>
            <p>{actor.email}</p>
          </div>
          <section
            className="profile-account"
            aria-labelledby="profile-account-heading"
          >
            <div className="eyebrow" id="profile-account-heading">
              ACCOUNT
            </div>
            <div className="panel-card profile-account-card">
              <div className="profile-account-row">
                <span>Name</span>
                <span className="profile-account-value">{actor.name}</span>
              </div>
              <div className="profile-account-row">
                <span>Email</span>
                <span className="profile-account-value">{actor.email}</span>
              </div>
              <div className="profile-account-row">
                <span>Password</span>
                <div className="profile-password-value">
                  <span className="profile-account-value">••••••••</span>
                  <button
                    type="button"
                    className="profile-password-change"
                    onClick={() => onOpenSheet("password")}
                  >
                    Change <ChevronRight size={16} />
                  </button>
                </div>
              </div>
            </div>
          </section>
          <div className="more-links panel-card">
            <button onClick={() => onOpenSheet("settings")}>
              <Settings /> Settings <ChevronRight />
            </button>
            <button onClick={() => setHelp(true)}>
              <CircleHelp /> Help &amp; support <ChevronRight />
            </button>
          </div>
          <button
            type="button"
            className="gc-logout-card"
            onClick={openLogoutConfirm}
          >
            <LogOut size={18} />
            <span>Log out</span>
          </button>
        </div>
      </div>
    </div>
  )
}
