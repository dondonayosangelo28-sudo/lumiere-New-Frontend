import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  ArrowLeft,
  Bell,
  CalendarDays,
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
import {
  TodaySection,
  type PersonalStatus,
  type TodayGroup,
  type TodayRow,
} from "./today-section"
import { eyebrowDate, greetingFor, shortDate } from "./schedule-dates"
import type { EventData, Stage } from "./events"
import type { OpsActor } from "../../operations/store"
import { initials } from "../../components/layout/Shell"
import Modal from "../../components/overlay/Modal"
type Origin = "Home" | "Events"
type UpdateItem = { id: string; title: string; message: string; time: string }
type SheetName = "settings" | "password"
function PageTitle({
  eyebrow,
  title,
  description,
}: {
  eyebrow?: string
  title: string
  description?: string
}) {
  return (
    <div className="page-heading">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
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
        <Search size={16} aria-hidden="true" />
        <span className="sr-only">Search events, assets, stages</span>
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
  now,
  assignedCount,
  openTaskCount,
  groups,
  attendanceRows,
  personalStatuses,
  updates,
  unreadCount,
  notificationsOn,
  onOpenNotifications,
  ...searchProps
}: {
  firstName: string
  now: Date | null
  assignedCount: number
  openTaskCount: number
  groups: TodayGroup[]
  attendanceRows: TodayRow[]
  personalStatuses: PersonalStatus[]
  updates: UpdateItem[]
  unreadCount: number
  notificationsOn: boolean
  onOpenNotifications: () => void
} & SearchProps) {
  return (
    <>
      <PageTitle
        eyebrow={now ? eyebrowDate(now) : "\u00a0"}
        title={now ? `${greetingFor(now)}, ${firstName}` : "\u00a0"}
        description="Here’s what’s happening with your events today."
      />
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
        attendanceRows={attendanceRows}
      />
      {updates.map((update) => (
        <button
          type="button"
          className="update-banner"
          key={update.id}
          onClick={onOpenNotifications}
        >
          <span className="update-icon">
            <Users size={18} />
          </span>
          <span className="update-banner-copy">
            <b>{update.title}</b>
            <p>{update.message}</p>
          </span>
          <span className="update-time">{update.time}</span>
        </button>
      ))}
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
function EventCard({
  event,
  onClick,
  showOnsiteDetails,
}: {
  event: EventData
  onClick: () => void
  showOnsiteDetails: boolean
}) {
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
              `${
                event.date.startsWith("Today")
                  ? "Today, "
                  : event.date.startsWith("Tomorrow")
                    ? "Tomorrow, "
                    : ""
              }${shortDate(event.dateKey)}${
                showOnsiteDetails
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
  return (
    <>
      <PageTitle
        eyebrow="YOUR ASSIGNMENTS"
        title="Assigned events"
        description="Events assigned to you and your crew."
      />
      <SearchField {...searchProps} openEvent={onOpen} />
      <div className="filter-chips">
        {["All", "Today", "Upcoming"].map((item) => (
          <button
            key={item}
            className={filter === item ? "selected" : ""}
            onClick={() => setFilter(item)}
          >
            {item}
            {item === "All" && <span>{assignedEvents.length}</span>}
            {item === "Today" && (
              <span>
                {
                  assignedEvents.filter(
                    ({ event }) => event.dateKey === todayKey,
                  ).length
                }
              </span>
            )}
            {item === "Upcoming" && (
              <span>
                {
                  assignedEvents.filter(({ event }) => event.dateKey > todayKey)
                    .length
                }
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="event-list">
        {!shown.length && (
          <p className="today-empty">No assigned events for this filter.</p>
        )}
        {shown.map(({ event, index }) => (
          <EventCard
            key={event.id}
            event={event}
            showOnsiteDetails={event.onsite}
            onClick={() => onOpen(index)}
          />
        ))}
      </div>
    </>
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
  return (
    <div className="event-page">
      <button
        type="button"
        className="back-link event-page-back"
        onClick={onBack}
      >
        <ArrowLeft size={16} /> Assigned events
      </button>
      <header className="event-page-header">
        <div className="event-tile-kicker">{event.type}</div>
        <h1>{event.name}</h1>
        <p>
          {event.dateKey
            ? `${
                event.date.startsWith("Today")
                  ? "Today, "
                  : event.date.startsWith("Tomorrow")
                    ? "Tomorrow, "
                    : ""
              }${shortDate(event.dateKey)}`
            : event.date}
          {event.onsite &&
            ` · Dispatch ${shortDate(event.dispatchDate)} · ${event.time}`}
        </p>
      </header>
      <div className="event-page-progress">
        <span className="event-tile-status">
          <span className="live-dot" aria-hidden="true" />
          {event.status}
        </span>
        <span className="event-page-progress-track">
          <span className="progress-line">
            <span style={{ width: `${event.progress}%` }} />
          </span>
          <b>{event.progress}%</b>
        </span>
      </div>
      <div className="panel-card event-page-facts">
        <dl className="event-facts">
          <div>
            <dt>Role</dt>
            <dd>{event.roleLabel}</dd>
          </div>
          {event.onsite && event.call && (
            <div>
              <dt>Call time</dt>
              <dd>{event.call}</dd>
            </div>
          )}
          {event.onsite && (
            <div>
              <dt>Venue</dt>
              <dd>{event.venue}</dd>
            </div>
          )}
          <div>
            <dt>Event progress</dt>
            <dd>{event.progress}%</dd>
          </div>
        </dl>
      </div>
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
  return (
    <div className="profile-page">
      <Modal title="Help & support" open={help} onClose={() => setHelp(false)}>
        <p>
          Open Events to check your assignments. Contact your team lead for task
          changes or Warehouse Operations for schedule and leave questions.
        </p>
      </Modal>
      <PageTitle
        eyebrow="YOUR ACCOUNT"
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
          <button onClick={onLogout}>
            <LogOut /> Log out
            <ChevronRight />
          </button>
        </div>
      </div>
    </div>
  )
}
