import { qualityInspectionEnabled } from "../../operations/quality-inspection"
import type { VenueLocation } from "../../operations/venue-location"
import {
  getEventManifestLines,
  getEventOutboundDepartureState,
  getPostEventPullOutReadiness,
  getScheduledLoadingLock,
  type OperationsStoreState,
  type WorkerContributionLog,
} from "../../operations/store"
import type { AccountIdentityRef } from "../../auth/identity"
import { crewWorkDays, evaluateAttendanceEligibility } from "../../operations/crew-plan"
import { currentAccountLookup, matchesAccountRef, toActorIdentityRef } from "../../operations/identity-helpers"
import {
  dispatchDay,
  getGroundCrewWorkspaceData,
  getProductionRosterForJob,
  getOnsiteRosterForEvent,
  formatManilaTime,
  formatManilaTimeRange,
  type EventScopeInfo,
  type JobScopeInfo,
} from "./ground-crew-model"
import { eventDateLabel } from "./schedule-dates"
import type { HomeAsset } from "./home-production"
import {
  onsiteStages,
  onsiteLockReason,
  attendanceWindowState,
  type EventData,
  type Stage,
  type StageState,
} from "./events"
import type { StageRecord } from "./stage-record"
import type { CrewReport } from "./reported-items"

export function getEventSummaryVenueName(
  venue: string,
  venueLocation?: VenueLocation,
): string {
  const savedName = venueLocation?.name?.trim() ?? ""
  const savedAddress = venueLocation?.address?.trim() ?? ""
  const rawVenue = venue.trim()

  const stripCombinedSuffix = (value: string): string => {
    if (!value) return ""
    if (savedAddress) {
      for (const sep of [" — ", " - "]) {
        const suffix = `${sep}${savedAddress}`
        if (
          value.length > suffix.length &&
          value.toLowerCase().endsWith(suffix.toLowerCase())
        ) {
          return value.slice(0, value.length - suffix.length).trim()
        }
      }
    }
    const emDashIdx = value.indexOf(" — ")
    if (emDashIdx > 0) {
      return value.slice(0, emDashIdx).trim()
    }
    return value
  }

  if (savedName) {
    const extracted = stripCombinedSuffix(savedName)
    if (extracted) return extracted
  }
  return stripCombinedSuffix(rawVenue) || rawVenue
}

export function attendanceFor(
  scope: EventScopeInfo,
  day: string,
  jobScope?: JobScopeInfo,
) {
  const { order } = scope
  const job = jobScope?.job
  const group = job ? "Production" as const : "Onsite" as const
  const logs = (job ? job.contributions : order.eventContributions) ?? []
  const roster = job
    ? getProductionRosterForJob(job, order)
    : getOnsiteRosterForEvent(order)
  const lookup = currentAccountLookup()
  const members = roster
    .filter((m) => evaluateAttendanceEligibility({
      order,
      job,
      workerRef: { accountId: m.crewAccountId, email: m.crewEmail },
      dateKey: day,
      lookup,
    }).eligible)
    .map((m) => ({
      ...m,
      log: logs.find(
        (l) =>
          l.manilaDate === day && matchesAccountRef(
            { accountId: l.crewAccountId, email: l.crewEmail },
            { accountId: m.crewAccountId, email: m.crewEmail },
          ),
      ),
    }))
  const pending = members.find((m) => m.log?.status === "Sent back")
  const marked = members.filter(
    (m) => m.log && m.log.status !== "Sent back",
  ).length
  return {
    day,
    group,
    jobId: job?.id,
    title: job?.spec.name ?? order.eventTitle,
    eventId: order.eventId,
    members,
    marked,
    done: members.length > 0 && marked === members.length,
    reason: pending?.log?.sendBackReason,
    lead: jobScope ? jobScope.isProductionLead : scope.isOnsiteLead,
  }
}
export type Attendance = ReturnType<typeof attendanceFor>

function checkpoints(state: OperationsStoreState, scope: EventScopeInfo) {
  const { order } = scope
  const lines = scope.hasOnsite
    ? getEventManifestLines(state, order.eventId)
    : []
  const items = lines.map((l) => ({
    ...l,
    label:
      l.name +
      " × " +
      l.plannedQty +
      (l.missingQty && l.missingQty > 0
        ? ` (${l.plannedQty} ready to load · ${l.missingQty} missing)`
        : "") +
      (lines.some((x) => x !== l && x.name === l.name) ? " · " + l.code : ""),
  }))
  const names = items.map((l) => l.label)
  const reports: CrewReport[] = []
  for (const r of state.incidentReports) {
    if (
      r.eventId !== order.eventId ||
      r.reportSource === "auto-return-checklist"
    )
      continue
    const line = items.find((l) => l.code === r.itemCode)
    if (!line) continue
    reports.push({
      id: reports.length + 1,
      item: line.label,
      quantity: String(r.quantity),
      note: r.description,
      type: r.reportType === "Damage" ? "Damaged" : "Missing",
      photo: r.photoUrl,
      status:
        r.resolutionStatus === "Resolved"
          ? r.resolutionType === "Recovered"
            ? "Rejected"
            : "Validated"
          : "Waiting for checking",
      managerNote: r.resolutionNotes,
      stage: r.checkpoint === "Venue Arrival" ? "arrival" : "pullout",
    })
  }
  const {
    venueArrival,
    postEventPullOut,
    loadingChecklist,
    outboundDeparture,
  } = order
  const records: Partial<Record<Stage, StageRecord>> = {}
  if (loadingChecklist)
    records.loading = {
      savedAt: new Date(loadingChecklist.submittedAt),
      location: loadingChecklist.location ?? { status: "not-shared" },
      completed: true,
    }
  if (venueArrival)
    records.arrival = {
      savedAt: new Date(venueArrival.submittedAt),
      location: venueArrival.location ?? { status: "not-shared" },
      completed: true,
    }
  if (postEventPullOut)
    records.pullout = {
      savedAt: new Date(postEventPullOut.confirmedAt),
      location: postEventPullOut.location ?? { status: "not-shared" },
      completed: true,
    }
  const departureState = getEventOutboundDepartureState(order)
  const stages: StageState = {
    records,
    checked: {
      loading: items
        .filter((l) => l.loadedQty >= l.plannedQty)
        .map((l) => l.label),
      arrival: venueArrival ? names : [],
      pullout: postEventPullOut ? names : [],
    },
    proof: { arrival: [], pullout: [] },
    reports,
    dispatchConfirmedAt:
      departureState.allDeparted && departureState.departedAt
        ? new Date(departureState.departedAt)
        : null,
  }
  const locks: Record<Stage, string | null> = {
    loading:
      lines.length || loadingChecklist
        ? null
        : "Waiting for Warehouse to release the manifest",
    arrival:
      scope.stageStatus.departedWarehouse || venueArrival
        ? null
        : departureState.partiallyDeparted
          ? `Opens after all trucks dispatch (${departureState.progressLabel})`
          : "Opens after truck dispatch",
    pullout: postEventPullOut
      ? null
      : !venueArrival
        ? "Opens after Venue Arrival"
        : getPostEventPullOutReadiness(order).canConfirmPullOut
          ? null
          : "Opens when the event ends",
  }
  return { items, names, stages, locks }
}

export function buildWorkspace(
  state: OperationsStoreState,
  workerOrEmail: string | AccountIdentityRef,
  now = Date.now(),
) {
  const actorRef = toActorIdentityRef(workerOrEmail)
  const data = getGroundCrewWorkspaceData(state, actorRef)
  const { todayKey } = data
  const marks: Record<string, ("Present" | "Absent" | "No report")[]> = {}
  const entries = data.eventScopes.map((scope, index) => {
    const { order, eventStartDate, assignedJobs } = scope
    const checkpointsForEvent = checkpoints(state, scope)
    const assets: HomeAsset[] = assignedJobs.map(
      ({ job, canSubmitVerification }) => {
        const reports =
          job.groupProgressReports?.filter(
            (r) => r.cumulativeQty !== undefined,
          ) ?? []
        const history = reports
          .map((r, i) => ({
            at: Date.parse(r.submittedAt),
            count: r.cumulativeQty!,
            change: r.cumulativeQty! - (reports[i - 1]?.cumulativeQty ?? 0),
          }))
          .reverse()
        return {
          eventIndex: index,
          id: job.id,
          name: job.spec.name,
          total: job.spec.requestedQty,
          count: job.completedQty,
          verified: job.status === "Ready to Load",
          inReview: job.status === "Awaiting Verification",
          updatedAt: history[0]?.at ?? null,
          history,
          canUpdate:
            canSubmitVerification &&
            !!job.productionWindow?.confirmed &&
            !order.warehouseClosed &&
            !["Awaiting Verification", "Ready to Load"].includes(job.status),
          starts: job.productionWindow?.startDate ?? "",
          referencePhotos: job.spec.referenceImages.map((src, i) => ({
            src,
            id: job.id + "-" + i,
            label: "Reference " + (i + 1),
          })),
        }
      },
    )
    const onsiteDays = crewWorkDays(order, actorRef).sort()
    const days = [
      ...new Set([
        ...onsiteDays,
        ...assignedJobs.flatMap((j) => crewWorkDays(order, actorRef, j.job)),
      ]),
    ]
    const eventMarks: typeof marks = {}
    function addMarks(logs?: WorkerContributionLog[]) {
      for (const l of logs ?? []) {
        if (!matchesAccountRef({ accountId: l.crewAccountId, email: l.crewEmail }, actorRef)) continue
        const list = (marks[l.manilaDate] ??= [])
        const mark =
          l.status === "Sent back"
            ? "No report"
            : l.attendance === "Absent"
              ? "Absent"
              : "Present"
        if (!list.includes(mark)) list.push(mark)
        const eventList = (eventMarks[l.manilaDate] ??= [])
        if (!eventList.includes(mark)) eventList.push(mark)
      }
    }
    if (scope.hasOnsite) addMarks(order.eventContributions)
    for (const j of assignedJobs) addMarks(j.job.contributions)
    const completed =
      assets.reduce((sum, a) => sum + a.count / Math.max(1, a.total), 0) +
      (scope.hasOnsite
        ? Number(scope.stageStatus.departedWarehouse) +
          Number(scope.stageStatus.arrivalDone) +
          Number(scope.stageStatus.pulloutDone)
        : 0)
    const total = assets.length + (scope.hasOnsite ? 3 : 0)
    const progress = order.warehouseClosed
      ? 100
      : Math.min(100, Math.round((100 * completed) / Math.max(1, total)))
    const roleLabel = [
      scope.hasProduction &&
        (scope.isProductionLeadOnAnyJob
          ? "Production Team Lead"
          : "Production Crew"),
      scope.hasOnsite &&
        (scope.isOnsiteLead ? "Onsite Event Lead" : "Onsite Crew"),
    ]
      .filter(Boolean)
      .join(" · ")
    const event: EventData = {
      roleLabel,
      id: order.eventId,
      days,
      name: order.eventTitle,
      type: order.theme + " · " + order.id,
      dateKey: eventStartDate,
      date: eventDateLabel(eventStartDate, todayKey),
      dispatchDate: dispatchDay(scope),
      productionKey: assets.map((a) => a.starts).sort()[0] ?? "",
      time: formatManilaTimeRange(order.startDateTime, order.endDateTime),
      call: scope.myOnsiteSchedules[0]?.startDateTime
        ? formatManilaTime(scope.myOnsiteSchedules[0].startDateTime)
        : "",
      venue: order.venue,
      venueName: getEventSummaryVenueName(order.venue, order.venueLocation),
      production: scope.hasProduction,
      onsite: scope.hasOnsite,
      productionApproved: assignedJobs.every(
        (a) => a.job.status === "Ready to Load",
      ),
      progress,
      color: "",
      status: order.warehouseClosed
        ? "Closed"
        : progress === 100
          ? assignedJobs.every((a) => a.job.status === "Ready to Load")
            ? "Complete"
            : "Pending verification"
          : completed ||
              days.some((d) => d <= todayKey) ||
              eventStartDate <= todayKey
            ? "In progress"
            : "Upcoming",
    }
    for (const stage of onsiteStages) {
      const { stages, locks } = checkpointsForEvent
      // Closed events can open all read-only checkpoints, even without a truck record.
      if (order.warehouseClosed) {
        locks[stage] = null
        continue
      }
      if (stages.records[stage]?.completed) continue
      const blocked = stage === "loading" && order.scheduledWarehouseLoadingAt
        ? getScheduledLoadingLock(state, order, now)
        : onsiteLockReason(event, todayKey, stage, stages)
      if (
        blocked &&
        !(stage === "arrival" && scope.stageStatus.departedWarehouse)
      )
        locks[stage] = blocked
    }
    const attendance: Attendance[] = []
    function addAttendance(js?: JobScopeInfo) {
      const logs = js ? js.job.contributions : order.eventContributions
      const scheduledDays = qualityInspectionEnabled
        ? crewWorkDays(order, actorRef, js?.job).sort()
        : []
      const inspectionDay = scheduledDays.find((day) => day >= todayKey) ?? scheduledDays.at(-1)
      const dates = new Set([
        inspectionDay ?? todayKey,
        ...(logs ?? [])
          .filter((l) => l.status === "Sent back")
          .map((l) => l.manilaDate),
      ])
      for (const day of dates) {
        const row = attendanceFor(scope, day, js)
        const window = attendanceWindowState(
          js
            ? {
                ...event,
                productionKey:
                  js.job.productionWindow?.startDate ?? event.productionKey,
                productionApproved: js.job.status === "Ready to Load",
              }
            : event,
          day,
          row.group,
          row.done,
        )
        if (!window.open && !row.reason && !row.done) continue
        if (row.members.some((m) => matchesAccountRef({ accountId: m.crewAccountId, email: m.crewEmail }, actorRef)))
          attendance.push(row)
      }
    }
    for (const js of assignedJobs) addAttendance(js)
    if (scope.hasOnsite) addAttendance()
    const address = order.venueLocation?.address?.trim() ||
      event.venue.split(" — ").slice(1).join(" — ").trim()
    const city = address.split(",").at(-1)?.trim()
    const venue = city && event.venueName.endsWith(", " + city)
      ? event.venueName.slice(0, -city.length - 2)
      : event.venueName
    const location = { venue, address: address === venue ? "" : address }
    return { event, eventMarks, location, index, scope, assets, attendance, ...checkpointsForEvent }
  })
  return { ...data, entries, marks }
}
export type CrewEntry = ReturnType<typeof buildWorkspace>["entries"][number]
export function needsUpdate(asset: HomeAsset) {
  return (
    asset.canUpdate &&
    asset.count < asset.total &&
    (!asset.updatedAt || Date.now() - asset.updatedAt >= 4 * 60 * 60 * 1000)
  )
}
