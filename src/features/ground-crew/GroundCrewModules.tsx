import { qualityInspectionEnabled } from "../../operations/quality-inspection"
import { productionStatus } from "./home-production"
import { notifyGroundCrewResult, useGroundCrewNotify } from "./feedback"
import "./ground-crew.css"
import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { Check, ChevronRight, Package, Users } from "lucide-react"
import type { Account } from "../../auth/store"
import {
  submitLeaveLetter,
  useOperationsNavigationContext,
  useOperationsStore,
  type OperationsNavigationContext,
  type OpsActor,
} from "../../operations/store"
import { shiftDays } from "../../operations/crew-plan"
import {
  compressImageToDataUrl,
  getNotificationReadSet,
  normalizeEmail,
} from "./ground-crew-model"
import { buildWorkspace, needsUpdate, type Attendance } from "./workspace"
import { EventsView, EventPage, HomeView, MoreView } from "./CrewPages"
import { EventDetail } from "./assigned-event-detail"
import { AttendancePage, ProductionPage } from "./CrewForms"
import { StagePage, stageIcons } from "./stage-page"
import { WorkRow } from "./work-row"
import {
  attendanceWindowState,
  onsiteStages,
  stageCheckedItems,
  stageNames,
  type Stage,
} from "./events"
import { shortDate } from "./schedule-dates"
import CrewCalendar, { type LeaveRequest } from "./crew-calendar"
import type {
  TodayRow,
  TodayGroup,
  PersonalStatus,
  PersonalAttendanceItem,
} from "./today-section"
import WarehouseArrival from "./ReturnAudit"
import { matchesAccountRef } from "../../operations/identity-helpers"

type Props = {
  account: Account
  actor: OpsActor
  moduleKey?: string
  rawRoute?: string
  onNavigate: (
    route: string,
    context?: string | Partial<OperationsNavigationContext>,
  ) => void
  onLogout?: () => void
}
export function GroundCrewDashboardSummary(props: Props) {
  return <GroundCrewModulePage {...props} moduleKey="home" />
}
export default function GroundCrewModulePage({
  account,
  actor,
  moduleKey,
  onNavigate,
  onLogout,
}: Props) {
  const store = useOperationsStore()
  const ctx = useOperationsNavigationContext()
  const notify = useGroundCrewNotify()
  const [searchQuery, setSearchQuery] = useState("")
  const [filter, setFilter] = useState("All")
  const [read, setRead] = useState(() => getNotificationReadSet(actor))
  const [, setLoadingClock] = useState(0)
  const now = Date.now()
  useEffect(() => {
    const nextLoadingTime = store.orderRequests.reduce((next, order) => {
      const scheduled = Date.parse(order.scheduledWarehouseLoadingAt ?? "")
      return scheduled > now && !order.warehouseClosed ? Math.min(next, scheduled) : next
    }, Infinity)
    if (!Number.isFinite(nextLoadingTime)) return
    const timer = window.setTimeout(
      () => setLoadingClock((revision) => revision + 1),
      Math.min(Math.max(0, nextLoadingTime - Date.now()), 2_147_483_647),
    )
    return () => window.clearTimeout(timer)
  }, [store.orderRequests, now])
  useEffect(() => {
    const sync = () => setRead(getNotificationReadSet(actor))
    sync()
    window.addEventListener("crew:read", sync)
    return () => window.removeEventListener("crew:read", sync)
  }, [actor.accountId, actor.email])
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [moduleKey, ctx.eventId, ctx.jobId, ctx.groundCrewOperation])
  const { entries, notifications, todayKey, marks, myLeaves } = buildWorkspace(
    store,
    actor,
    now,
  )
  const unread = notifications.filter((n) => !read.has(n.id))
  const list = () =>
    onNavigate("module-events", { groundCrewOperation: "overview" })
  const showEvent = (eventId: string) =>
    onNavigate("module-events", { eventId, groundCrewOperation: "event" })
  const openAsset = (jobId: string, i: number, sourceRoute: string) =>
    onNavigate("module-events", {
      eventId: entries[i].event.id,
      jobId,
      groundCrewOperation: "evidence",
      sourceRoute,
    })
  const openStage = (i: number, stage: Stage, sourceRoute: string) =>
    onNavigate("module-events", {
      eventId: entries[i].event.id,
      groundCrewOperation: stage === "arrival" ? "venue-arrival" : stage,
      sourceRoute,
    })
  const openAttendance = (row: Attendance, sourceRoute: string) =>
    onNavigate("module-events", {
      eventId: row.eventId,
      jobId: row.jobId,
      workGroup: row.group,
      attendanceDate: row.day,
      groundCrewOperation: "attendance",
      sourceRoute,
    })
  const search = {
    searchQuery,
    setSearchQuery,
    searchEvents: entries,
    productionAssets: entries.flatMap((e) => e.assets),
    stages: onsiteStages,
    stageNames,
    lockFor: (i: number, s: Stage) => entries[i].locks[s],
    openAsset,
    openStage,
  }
  function home() {
    const groups: TodayGroup[] = [],
      attendanceRows: TodayRow[] = [],
      personalStatuses: PersonalStatus[] = [],
      personalAttendanceItems: PersonalAttendanceItem[] = []
    for (const {
      event,
      scope,
      assets,
      attendance,
      stages,
      index,
      locks,
      names,
    } of entries) {
      if (scope.order.warehouseClosed) continue
      const rows: TodayRow[] = []
      for (const row of attendance) {
        if (!row.lead) {
          const log = row.members.find((m) =>
            matchesAccountRef({ accountId: m.crewAccountId, email: m.crewEmail }, actor),
          )?.log
          const status: PersonalStatus = !log
            ? "Not yet taken"
            : log.attendance === "Absent"
              ? "Absent"
              : "Present"
          personalStatuses.push(status)
          personalAttendanceItems.push({
            key: [event.id, row.group, row.jobId, row.day].join("-"),
            status,
            detail: [row.group, shortDate(row.day), row.title].filter(Boolean).join(" · "),
            title: row.title || event.name,
            meta: [row.group, shortDate(row.day)].filter(Boolean).join(" · "),
          })
          continue
        }
        attendanceRows.push({
          key: [event.id, row.group, row.jobId, row.day].join("-"),
          title: row.reason ? "Correct attendance" : "Take attendance",
          icon: <Users size={18} />,
          detail: [
            row.group,
            shortDate(row.day),
            row.marked + " of " + row.members.length + " marked",
            row.title,
          ].join(" · "),
          status: row.done ? "Done" : "Open",
          tone: row.done ? "done" : "open",
          done: row.done,
          onOpen: () => openAttendance(row, "Home"),
        })
      }
      for (const asset of assets) {
        const job = scope.assignedJobs.find((j) => j.job.id === asset.id)!
        if (
          !qualityInspectionEnabled &&
          !job.mySchedules.some((s) => shiftDays(s).includes(todayKey)) &&
          !(
            asset.starts &&
            asset.starts <= todayKey &&
            (job.job.productionWindow!.deadlineDate >= todayKey ||
              job.job.status === "Needs Correction")
          )
        )
          continue
        const done = job.job.status === "Ready to Load"
        const urgent = needsUpdate(asset)
        rows.push({
          key: asset.id,
          title: asset.name,
          icon: done ? <Check size={18} /> : <Package size={18} />,
          detail: asset.count + " of " + asset.total,
          status: productionStatus(asset, urgent),
          tone: done ? "done" : urgent ? "urgent" : "open",
          done,
          onOpen: () => openAsset(asset.id, index, "Home"),
        })
      }
      const showOnsiteSteps =
        qualityInspectionEnabled ||
        scope.myOnsiteSchedules.some((s) => shiftDays(s).includes(todayKey)) ||
          (event.dispatchDate <= todayKey && todayKey <= scope.eventEndDate) ||
          (scope.stageStatus.departedWarehouse && !scope.stageStatus.pulloutDone)
      const scheduledLoadingStarted =
        Date.parse(scope.order.scheduledWarehouseLoadingAt ?? "") <= now &&
        todayKey <= scope.eventEndDate
      if (event.onsite && (showOnsiteSteps || scheduledLoadingStarted)) {
        for (const stage of onsiteStages) {
          if (!showOnsiteSteps && stage !== "loading") continue
          const Icon = stageIcons[stage],
            locked = locks[stage]
          const done = !!stages.records[stage]?.completed
          const count = stageCheckedItems(stage, names, stages).length
          rows.push({
            key: stage,
            icon: done ? <Check size={18} /> : <Icon size={18} />,
            title: stageNames[stage],
            detail:
              locked ??
              count +
              " of " +
              names.length +
              (stage === "loading" ? " loaded" : " checked"),
            status: locked ? "Locked" : done ? "Done" : "Open",
            tone: locked ? "locked" : done ? "done" : "open",
            done,
            disabled: !!locked,
            onOpen: () => openStage(index, stage, "Home"),
          })
        }
      }
      if (rows.length) groups.push({ key: event.id, event, rows })
    }
    return (
      <HomeView
        {...search}
        origin="Home"
        firstName={account.firstName}
        assignedCount={entries.length}
        openTaskCount={
          [...attendanceRows, ...groups.flatMap((g) => g.rows)].filter(
            (r) => !r.done && !r.disabled,
          ).length
        }
        groups={groups}
        attendanceRows={attendanceRows}
        personalStatuses={personalStatuses}
        personalAttendanceItems={personalAttendanceItems}
        unreadCount={unread.length}
        notificationsOn
        onOpenNotifications={() =>
          window.dispatchEvent(new Event("crew:updates"))
        }
        onMarkUpdateRead={(id) =>
          window.dispatchEvent(
            new CustomEvent("crew:mark-read", { detail: { id } }),
          )
        }
        updates={entries
          .filter(
            ({ event, scope }) =>
              !scope.order.warehouseClosed && event.days.includes(todayKey),
          )
          .map(({ event, scope, location }) => {
            const linkedNotification =
              notifications.find(
                (n) =>
                  n.eventId === event.id &&
                  (!n.actionTarget?.op || n.actionTarget.op === "event"),
              ) ?? notifications.find((n) => n.eventId === event.id)
            const role = [
              scope.hasProduction &&
                (scope.isProductionLeadOnAnyJob
                  ? "Production Team Lead"
                  : "Production Crew"),
              scope.hasOnsite &&
                (scope.isOnsiteLead ? "Onsite Event Lead" : "Onsite Crew"),
            ]
              .filter(Boolean)
              .join(" · ")
            return {
              id: event.id,
              notificationId: linkedNotification?.id,
              eventId: event.id,
              title: event.name,
              role: role || event.roleLabel,
              ...location,
              eventDate: shortDate(scope.eventStartDate),
              time: shortDate(todayKey),
            }
          })}
        openEvent={(i) => showEvent(entries[i].event.id)}
      />
    )
  }
  async function sendLeave(req: LeaveRequest) {
    try {
      const photoUrls = await Promise.all(
        (req.photos ?? []).map((p) => compressImageToDataUrl(p.file!)),
      )
      return notifyGroundCrewResult(
        notify,
        await submitLeaveLetter(actor, {
          requestedStart: req.from,
          requestedEnd: req.to,
          message: req.message,
          photoUrls,
        }),
        "",
      )
    } catch {
      notify("Choose valid leave attachments.")
      return false
    }
  }
  function content() {
    if (moduleKey === "home") return home()
    if (moduleKey === "profile")
      return (
        <MoreView
          actor={actor}
          onOpenSheet={(s) => {
            const openMenu = s === "settings"
            if (typeof window !== "undefined" && window.innerWidth < 1024) {
              window.history.pushState(
                { ...(window.history.state ?? {}), gcSettings: openMenu ? "menu" : "settings-security" },
                "",
              )
            }
            onNavigate(openMenu ? "settings-profile" : "settings-security")
          }}
          onLogout={() => onLogout?.()}
        />
      )
    if (moduleKey === "calendar") {
      const requests: LeaveRequest[] = myLeaves.map((l) => ({
        id: Date.parse(l.submittedAt),
        submittedAt: l.submittedAt,
        from: l.requestedStart,
        to: l.requestedEnd,
        message: l.message,
        status:
          l.status === "Approved" &&
            ((l.startDate && l.startDate !== l.requestedStart) ||
              (l.endDate && l.endDate !== l.requestedEnd))
            ? "Adjusted"
            : l.status,
        adjustedFrom: l.startDate,
        adjustedTo: l.endDate,
        decisionNote: l.decisionNote,
        photos: l.photoUrls?.map((src, i) => ({
          id: l.id + i,
          label: "Attachment " + (i + 1),
          src,
        })),
      }))
      return (
        <CrewCalendar
          requests={requests}
          setRequests={sendLeave}
          events={entries.map(({ event, eventMarks, location }) => ({ ...event, eventMarks, location }))}
          eventScopes={entries.map((e) => e.scope)}
          workerAccountId={account.id}
          workerEmail={account.email}
          attendanceMarks={marks}
          onsiteEventLead={
            entries.find((e) => e.event.onsite && e.event.dateKey === todayKey)
              ?.scope.order.teamLeadName ?? ""
          }
        />
      )
    }
    const entry = entries.find((e) => e.event.id === ctx.eventId)
    if (!entry || ctx.groundCrewOperation === "overview")
      return (
        <EventsView
          {...search}
          origin="Events"
          assignedEvents={entries}
          todayKey={todayKey}
          filter={filter}
          setFilter={setFilter}
          onOpen={(i) => showEvent(entries[i].event.id)}
        />
      )
    const { event, scope, index, assets, attendance, locks, stages, names } =
      entry
    const op = ctx.groundCrewOperation
    const source = ctx.sourceRoute ?? "Events"
    const back = () =>
      source === "Home" ? onNavigate("overview") : showEvent(event.id)
    const task = attendance.find(
      (a) =>
        a.lead &&
        a.group === ctx.workGroup &&
        a.jobId === ctx.jobId &&
        a.day === ctx.attendanceDate,
    )
    if (op === "attendance" && task && !scope.order.warehouseClosed)
      return (
        <AttendancePage
          key={[event.id, task.jobId, task.day].join("-")}
          row={task}
          actor={actor}
          onBack={back}
        />
      )
    const asset = assets.find((a) => a.id === ctx.jobId)
    if (op === "evidence" && asset)
      return (
        <ProductionPage
          key={asset.id}
          entry={entry}
          asset={asset}
          actor={actor}
          onBack={back}
        />
      )
    const stage =
      op === "venue-arrival"
        ? "arrival"
        : op === "loading" || op === "pullout"
          ? op
          : null
    if (stage && event.onsite && !locks[stage])
      return (
        <StagePage
          key={event.id + stage}
          actor={actor}
          entry={entry}
          stage={stage}
          onBack={back}
          onStageChange={(s) => openStage(index, s, source)}
        />
      )
    function attendanceLabel(group: "Onsite" | "Production") {
      const rows = attendance.filter((r) => r.group === group)
      if (rows.length) return rows.every((r) => r.done) ? "Submitted" : "Open"
      const hasSubmittedLogs =
        group === "Production"
          ? scope.assignedJobs.some((j) =>
              (j.job.contributions ?? []).some((l) => l.status !== "Sent back"),
            )
          : (scope.order.eventContributions ?? []).some(
              (l) => l.status !== "Sent back",
            )
      const status = attendanceWindowState(
        event,
        todayKey,
        group,
        hasSubmittedLogs,
      )
      return status.open ? "No shift today" : status.text
    }
    const audit = scope.isOnsiteLead && scope.stageStatus.pulloutDone
    if (op === "return-audit" && audit)
      return (
        <WarehouseArrival key={event.id} actor={actor} entry={entry} onBack={back} />
      )
    const attendanceEntries = attendance.map((a) => {
      const myLog = a.members.find((m) =>
        matchesAccountRef({ accountId: m.crewAccountId, email: m.crewEmail }, actor),
      )?.log
      const canOpen = !scope.order.warehouseClosed && a.lead
      const submitted = a.lead
        ? a.done
        : Boolean(myLog && myLog.status !== "Sent back")
      const statusLabel = a.lead
        ? a.done
          ? "Done"
          : scope.order.warehouseClosed
            ? "Closed"
            : a.reason
              ? "Sent back"
              : "Open"
        : !myLog
          ? "Pending"
          : myLog.status === "Sent back"
            ? "Sent back"
            : myLog.attendance
      return {
        a,
        canOpen,
        submitted,
        statusLabel,
      }
    })
    const submittedAttendanceCount = attendanceEntries.filter(
      (item) => item.submitted,
    ).length
    return (
      <div className="event-page-transition" key={event.id}>
        <EventPage event={event} onBack={list}>
          {attendanceEntries.length > 0 && (
            <section className="gc-section-block" aria-labelledby="gcAttendanceHeading">
              <div className="gc-section-head">
                <span className="gc-section-eyebrow" id="gcAttendanceHeading">
                  Attendance
                </span>
                <span className="gc-section-sub">
                  {submittedAttendanceCount} of {attendanceEntries.length} submitted
                </span>
              </div>
              <div className="gc-detail-card">
                {attendanceEntries.map(({ a, canOpen, submitted, statusLabel }) => {
                  const rowBody = (
                    <>
                      <span className="gc-row-left">
                        <span className="gc-row-icon" aria-hidden="true">
                          <Users size={18} strokeWidth={1.8} />
                        </span>
                        <span className="gc-row-copy">
                          <span className="gc-row-title">
                            {a.group} attendance
                          </span>
                          <span className="gc-row-sub">
                            {a.title} · {shortDate(a.day)}
                          </span>
                        </span>
                      </span>
                      <span className="gc-row-right">
                        {submitted ? (
                          <span className="gc-status-done-text">
                            {statusLabel}
                          </span>
                        ) : statusLabel === "Sent back" ? (
                          <span className="gc-status-urgent-pill">
                            {statusLabel}
                          </span>
                        ) : canOpen ? (
                          <span className="gc-status-open-pill">
                            {statusLabel}
                          </span>
                        ) : (
                          <span className="gc-status-locked-text">
                            {statusLabel}
                          </span>
                        )}
                        {canOpen && (
                          <ChevronRight
                            className="gc-row-chevron"
                            size={15}
                            strokeWidth={2.2}
                            aria-hidden="true"
                          />
                        )}
                      </span>
                    </>
                  )
                  const key = [a.group, a.jobId, a.day].join("-")
                  if (canOpen) {
                    return (
                      <button
                        key={key}
                        type="button"
                        className="gc-detail-row"
                        onClick={() => openAttendance(a, "Events")}
                      >
                        {rowBody}
                      </button>
                    )
                  }
                  return (
                    <div key={key} className="gc-detail-row is-readonly">
                      {rowBody}
                    </div>
                  )
                })}
              </div>
            </section>
          )}
          <EventDetail
            productionAttendanceStatus={attendanceLabel("Production")}
            onsiteAttendanceStatus={attendanceLabel("Onsite")}
            event={event}
            assets={assets}
            manifest={names}
            todayKey={todayKey}
            onsiteLead={scope.isOnsiteLead}
            state={stages}
            lockReasons={locks}
            needsUpdate={needsUpdate}
            onOpenAsset={(id) => openAsset(id, index, "Events")}
            onOpenStage={(s) => openStage(index, s, "Events")}
            warehouseArrival={
              audit
                ? {
                    done: Boolean(scope.order.warehouseClosed),
                    onOpen: () =>
                      onNavigate("module-events", {
                        eventId: event.id,
                        groundCrewOperation: "return-audit",
                      }),
                  }
                : undefined
            }
          />
        </EventPage>
      </div>
    )
  }
  return (
    <div className="crew-ui crew-content dashboard-surfaces" key={actor.accountId ?? actor.email}>
      {content()}
      {createPortal(
        <div className="crew-ui" id="crew-overlays" />,
        document.body,
      )}
    </div>
  )
}
