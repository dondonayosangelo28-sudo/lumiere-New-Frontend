import {
  isCrewPlanConfirmedForEmail,
  isOnsiteWorker,
} from "../../operations/crew-plan"
import {
  matchesAccountListRef,
  matchesAccountRef,
  resolveOpsEmailAccountId,
  toActorIdentityRef,
} from "../../operations/identity-helpers"
import { normalizeAccountId, type AccountIdentityRef } from "../../auth/identity"
import { MANILA_TIME_ZONE } from "../../auth/manilaTime"
import {
  getEventManifestLines,
  getEventOutboundDepartureState,
} from "../../operations/store"
import type {
  FabricationJob,
  LeaveLetterRecord,
  OperationsStoreState,
  ShiftScheduleWindow,
  WarehouseOrderRequest,
} from "../../operations/types"

export type OnsiteStageKey = "loading" | "arrival" | "pullout" | "return-audit"

export type CrewRoleCapabilitySummary = {
  hasProductionCrew: boolean
  hasProductionLead: boolean
  hasOnsiteCrew: boolean
  hasOnsiteLead: boolean
  label: string
}

export type JobScopeInfo = {
  job: FabricationJob
  order: WarehouseOrderRequest
  assigned: boolean
  isProductionLead: boolean
  canSubmitVerification: boolean
  canSubmitGroupReport: boolean
  myAssignments: NonNullable<FabricationJob["assignments"]>
  mySchedules: ShiftScheduleWindow[]
  roleLabel: "Production Team Lead" | "Production Crew"
}

export type EventScopeInfo = {
  order: WarehouseOrderRequest
  assignedJobs: JobScopeInfo[]
  hasProduction: boolean
  isProductionLeadOnAnyJob: boolean
  hasOnsite: boolean
  isOnsiteLead: boolean
  myOnsiteDuties: NonNullable<WarehouseOrderRequest["eventAssignments"]>
  myLegacyAssignments: WarehouseOrderRequest["crewAssignments"]
  myOnsiteSchedules: ShiftScheduleWindow[]
  stageStatus: {
    loadingDone: boolean
    departedWarehouse: boolean
    arrivalDone: boolean
    pulloutDone: boolean
    returnArrivalDone: boolean
    returnChecklistDone: boolean
  }
  eventStartDate: string
  eventEndDate: string
}

export type CrewNotificationItem = {
  id: string
  eventId?: string
  jobId?: string
  title: string
  detail: string
  timestamp: string
  tone: "info" | "warning" | "success" | "danger"
  actionTarget?: {
    route: string
    eventId?: string
    jobId?: string
    op?: OnsiteStageKey | "event" | "evidence"
  }
}

export function normalizeEmail(email: unknown): string {
  return typeof email === "string" ? email.trim().toLowerCase() : ""
}

export function getManilaTodayKey(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: MANILA_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

export function toManilaDateKey(input?: string | null): string {
  if (!input) return ""
  const raw = input.trim()
  if (!raw) return ""
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(raw))
    return raw.slice(0, 10)
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) return ""
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: MANILA_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().slice(0, 10)
  }
}

export function formatShortDateKey(dateKey: string): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  return new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TIME_ZONE,
    month: "short",
    day: "numeric",
  }).format(d)
}

export function formatDateRangeKeys(startKey: string, endKey: string): string {
  if (!startKey) return "Schedule TBD"
  if (!endKey || startKey === endKey) return formatShortDateKey(startKey)
  return `${formatShortDateKey(startKey)} - ${formatShortDateKey(endKey)}`
}

export function formatManilaTime(isoOrLocal: string): string {
  const raw = isoOrLocal.trim()
  if (!raw) return ""
  const hasTz = /[zZ]$|[+-]\d{2}:\d{2}$/.test(raw)
  const date = new Date(
    hasTz ? raw : `${raw.length === 16 ? `${raw}:00` : raw}+08:00`,
  )
  if (Number.isNaN(date.getTime())) return raw
  return new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    hourCycle: "h12",
  })
    .format(date)
    .toUpperCase()
}

export function formatManilaTimeRange(
  startIsoOrLocal: string,
  endIsoOrLocal: string,
): string {
  const s = formatManilaTime(startIsoOrLocal)
  const e = formatManilaTime(endIsoOrLocal)
  if (s && e) return `${s} - ${e}`
  return s || e || "Scheduled shift"
}

export function isWorkerAssignedToProductionJob(
  job: FabricationJob,
  workerOrEmail: string | AccountIdentityRef,
): boolean {
  const actorRef = toActorIdentityRef(workerOrEmail)
  if (!actorRef.accountId && !normalizeEmail(actorRef.email)) return false
  if (
    (job.assignments ?? []).some((a) =>
      matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef),
    ) ||
    matchesAccountListRef(
      { accountIds: job.participantAccountIds, emails: job.participantEmails },
      actorRef,
    ) ||
    matchesAccountListRef(
      { accountIds: job.assignedCrewAccountIds, emails: job.assignedCrewEmails },
      actorRef,
    ) ||
    (job.schedules ?? []).some(
      (s) =>
        s.status === "scheduled" &&
        matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, actorRef),
    )
  ) {
    return true
  }
  const mode = job.assignmentMode ?? "group"
  const participants = job.participantEmails?.length
    ? job.participantEmails
    : job.assignedCrewEmails
  if (mode === "individual" && participants.length <= 1) {
    return false
  }
  return matchesAccountRef(
    {
      accountId: job.productionLeadAccountId ?? job.inheritedLeadAccountId,
      email: job.productionLeadEmail ?? job.inheritedLeadEmail,
    },
    actorRef,
  )
}

export function isProductionLeadForJob(
  job: FabricationJob,
  workerOrEmail: string | AccountIdentityRef,
): boolean {
  const actorRef = toActorIdentityRef(workerOrEmail)
  if (!actorRef.accountId && !normalizeEmail(actorRef.email)) return false
  return matchesAccountRef(
    {
      accountId: job.productionLeadAccountId ?? job.inheritedLeadAccountId,
      email: job.productionLeadEmail ?? job.inheritedLeadEmail,
    },
    actorRef,
  )
}

export function canSubmitJobVerificationForWorker(
  job: FabricationJob,
  workerOrEmail: string | AccountIdentityRef,
): boolean {
  const actorRef = toActorIdentityRef(workerOrEmail)
  if (!actorRef.accountId && !normalizeEmail(actorRef.email)) return false
  const mode = job.assignmentMode ?? "group"
  const isLead = isProductionLeadForJob(job, actorRef)
  const participants = job.participantEmails?.length
    ? job.participantEmails
    : job.assignedCrewEmails
  const participantIds = job.participantAccountIds?.length
    ? job.participantAccountIds
    : job.assignedCrewAccountIds
  if (mode === "group") return isLead
  if (participants.length > 1) return isLead
  if (participants.length === 1) {
    return matchesAccountRef(
      { accountId: participantIds?.[0], email: participants[0] },
      actorRef,
    )
  }
  return false
}

export function getJobScope(
  job: FabricationJob,
  order: WarehouseOrderRequest,
  workerOrEmail: string | AccountIdentityRef,
): JobScopeInfo {
  const actorRef = toActorIdentityRef(workerOrEmail)
  const assigned = isWorkerAssignedToProductionJob(job, actorRef)
  const isLead = isProductionLeadForJob(job, actorRef)
  const mode = job.assignmentMode ?? "group"
  return {
    job,
    order,
    assigned,
    isProductionLead: isLead,
    canSubmitVerification: canSubmitJobVerificationForWorker(job, actorRef),
    canSubmitGroupReport: mode === "group" && isLead,
    myAssignments: (job.assignments ?? []).filter((a) =>
      matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef),
    ),
    mySchedules: (job.schedules ?? []).filter(
      (s) =>
        s.status === "scheduled" &&
        matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, actorRef),
    ),
    roleLabel: isLead ? "Production Team Lead" : "Production Crew",
  }
}

export function getEventScope(
  state: OperationsStoreState,
  order: WarehouseOrderRequest,
  workerOrEmail: string | AccountIdentityRef,
): EventScopeInfo | null {
  const actorRef = toActorIdentityRef(workerOrEmail)
  if (!actorRef.accountId && !normalizeEmail(actorRef.email)) return null

  const assignedJobs = state.fabricationJobs
    .filter((j) => j.eventId === order.eventId)
    .map((j) => getJobScope(j, order, actorRef))
    .filter((js) => js.assigned)

  const isOnsiteLead =
    matchesAccountRef({ accountId: order.teamLeadAccountId, email: order.teamLeadEmail }, actorRef) &&
    isOnsiteWorker(order, actorRef)
  const myOnsiteDuties = (order.eventAssignments ?? []).filter((a) =>
    matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef),
  )
  const myLegacyAssignments = order.crewAssignments.filter((a) =>
    matchesAccountRef({ accountId: a.crewAccountId, email: a.crewEmail }, actorRef),
  )
  const myOnsiteSchedules = (order.eventSchedules ?? []).filter(
    (s) =>
      s.status === "scheduled" &&
      matchesAccountRef({ accountId: s.crewAccountId, email: s.crewEmail }, actorRef),
  )
  const hasProduction = assignedJobs.length > 0
  const hasOnsite = isOnsiteWorker(order, actorRef)

  if (!hasProduction && !hasOnsite) return null

  const departureState = getEventOutboundDepartureState(order)

  return {
    order,
    assignedJobs,
    hasProduction,
    isProductionLeadOnAnyJob: assignedJobs.some((j) => j.isProductionLead),
    hasOnsite,
    isOnsiteLead,
    myOnsiteDuties,
    myLegacyAssignments,
    myOnsiteSchedules,
    stageStatus: {
      loadingDone: Boolean(order.loadingChecklist && departureState.allDeparted),
      departedWarehouse: departureState.allDeparted,
      arrivalDone: Boolean(order.venueArrival),
      pulloutDone: Boolean(order.postEventPullOut),
      returnArrivalDone: Boolean(order.warehouseArrival),
      returnChecklistDone: Boolean(order.returnChecklist),
    },
    eventStartDate: toManilaDateKey(order.startDateTime),
    eventEndDate:
      toManilaDateKey(order.endDateTime) ||
      toManilaDateKey(order.startDateTime),
  }
}

export function getGroundCrewWorkspaceData(
  state: OperationsStoreState,
  workerOrEmail: string | AccountIdentityRef,
) {
  const actorRef = toActorIdentityRef(workerOrEmail)
  const eventScopes = state.orderRequests
    .map((order) => getEventScope(state, order, actorRef))
    .filter((s): s is EventScopeInfo => Boolean(s))
    .sort((a, b) => a.eventStartDate.localeCompare(b.eventStartDate))

  const allAssignedJobs = eventScopes.flatMap((es) => es.assignedJobs)

  const hasProductionLead = allAssignedJobs.some((j) => j.isProductionLead)
  const hasProductionCrew = allAssignedJobs.some((j) => !j.isProductionLead)
  const hasOnsiteLead = eventScopes.some((e) => e.isOnsiteLead)
  const hasOnsiteCrew = eventScopes.some((e) => e.hasOnsite && !e.isOnsiteLead)

  const parts: string[] = []
  if (hasProductionLead) parts.push("Production Team Lead")
  else if (hasProductionCrew) parts.push("Production Crew")
  if (hasOnsiteLead) parts.push("Onsite Event Lead")
  else if (hasOnsiteCrew) parts.push("Onsite Crew")

  const capabilitySummary: CrewRoleCapabilitySummary = {
    hasProductionCrew: hasProductionCrew || hasProductionLead,
    hasProductionLead,
    hasOnsiteCrew: hasOnsiteCrew || hasOnsiteLead,
    hasOnsiteLead,
    label: parts.length > 0 ? parts.join(" + ") : "Unassigned Ground Crew",
  }

  const todayKey = getManilaTodayKey()
  const myLeaves = (state.leaveLetters ?? []).filter((l) =>
    matchesAccountRef({ accountId: l.crewAccountId, email: l.crewEmail }, actorRef),
  )
  const notifications = buildCrewNotifications(
    state,
    eventScopes,
    myLeaves,
    actorRef,
  )

  return {
    eventScopes,
    allAssignedJobs,
    capabilitySummary,
    todayKey,
    myLeaves,
    notifications,
  }
}

export function dispatchDay(scope: EventScopeInfo) {
  return (
    scope.myOnsiteSchedules
      .map((s) => toManilaDateKey(s.startDateTime))
      .sort()[0] || scope.eventStartDate
  )
}

function buildCrewNotifications(
  state: OperationsStoreState,
  eventScopes: EventScopeInfo[],
  myLeaves: LeaveLetterRecord[],
  actorRef: AccountIdentityRef,
): CrewNotificationItem[] {
  const items: CrewNotificationItem[] = []

  for (const es of eventScopes) {
    const order = es.order
    const delivery = state.crewNotificationDeliveries?.find(
      (d) =>
        d.eventId === order.eventId &&
        matchesAccountRef({ accountId: d.crewAccountId, email: d.crewEmail }, actorRef),
    )
    if (delivery || isCrewPlanConfirmedForEmail(state, order, actorRef)) {
      const role = [
        es.hasProduction &&
          (es.isProductionLeadOnAnyJob
            ? "Production Team Lead"
            : "Production Crew"),
        es.hasOnsite && (es.isOnsiteLead ? "Onsite Event Lead" : "Onsite Crew"),
      ]
        .filter(Boolean)
        .join(" + ")
      const timestamp =
        delivery?.deliveredAt ||
        es.assignedJobs[0]?.job.productionWindow?.confirmedAt ||
        order.approvedAt
      items.push({
        id:
          delivery?.id ??
          [
            "assignment",
            order.eventId,
            role,
            order.startDateTime,
            timestamp,
          ].join("-"),
        eventId: order.eventId,
        title: order.eventTitle,
        detail:
          role +
          " · " +
          formatShortDateKey(es.eventStartDate) +
          "\n" +
          order.venue,
        timestamp,
        tone: "info",
        actionTarget: {
          route: "module-events",
          eventId: order.eventId,
          op: "event",
        },
      })
    }
    for (const js of es.assignedJobs) {
      const openCorr = (js.job.correctionRequests ?? []).filter(
        (c) => !c.resolvedAt,
      )
      if (
        openCorr.length > 0 &&
        (js.job.status === "In Production" ||
          js.job.status === "Needs Correction")
      ) {
        for (const corr of openCorr) {
          const assignedToCorrection =
            !corr.responsibleCrewEmails?.length ||
            matchesAccountListRef(
              {
                accountIds: corr.responsibleCrewAccountIds,
                emails: corr.responsibleCrewEmails,
              },
              actorRef,
            )
          if (!assignedToCorrection) continue
          items.push({
            id: `corr-${corr.id}`,
            eventId: es.order.eventId,
            jobId: js.job.id,
            title: `Correction requested · ${js.job.spec.name}`,
            detail: corr.explanation,
            timestamp: corr.requestedAt,
            tone: "warning",
            actionTarget: {
              route: "module-events",
              eventId: es.order.eventId,
              jobId: js.job.id,
              op: "evidence",
            },
          })
        }
      }
      for (const log of js.job.contributions ?? []) {
        if (
          matchesAccountRef({ accountId: log.crewAccountId, email: log.crewEmail }, actorRef) &&
          log.status === "Sent back"
        ) {
          items.push({
            id: `sb-job-${log.id}-${log.sentBackAt ?? ""}`,
            eventId: es.order.eventId,
            jobId: js.job.id,
            title: `Attendance sent back · ${js.job.spec.name}`,
            detail:
              log.sendBackReason ||
              `Sent back on ${log.manilaDate} for correction.`,
            timestamp: log.sentBackAt || log.updatedAt || log.submittedAt,
            tone: "danger",
            actionTarget: {
              route: "module-events",
              eventId: es.order.eventId,
              jobId: js.job.id,
              op: "evidence",
            },
          })
        }
      }
    }

    for (const log of es.order.eventContributions ?? []) {
      if (
        matchesAccountRef({ accountId: log.crewAccountId, email: log.crewEmail }, actorRef) &&
        log.status === "Sent back"
      ) {
        items.push({
          id: `sb-evt-${log.id}-${log.sentBackAt ?? ""}`,
          eventId: es.order.eventId,
          title: `Onsite attendance sent back · ${es.order.eventTitle}`,
          detail:
            log.sendBackReason ||
            `Sent back on ${log.manilaDate} for correction.`,
          timestamp: log.sentBackAt || log.updatedAt || log.submittedAt,
          tone: "danger",
          actionTarget: {
            route: "module-events",
            eventId: es.order.eventId,
            op: "event",
          },
        })
      }
    }

    if (
      es.isOnsiteLead &&
      !es.order.loadingChecklist &&
      !es.order.warehouseClosed &&
      getManilaTodayKey() >= dispatchDay(es) &&
      !es.assignedJobs.some((j) => j.job.status !== "Ready to Load")
    ) {
      const lines = getEventManifestLines(state, es.order.eventId)
      if (lines.length > 0) {
        items.push({
          id: `lead-load-${es.order.eventId}`,
          eventId: es.order.eventId,
          title: es.order.eventTitle,
          detail: `${lines.length} manifest item(s) released for Dispatch Loading verification.`,
          timestamp: es.order.manifestPreparedAt || es.order.approvedAt,
          tone: "info",
          actionTarget: {
            route: "module-events",
            eventId: es.order.eventId,
            op: "loading",
          },
        })
      }
    }
  }

  for (const leave of myLeaves) {
    if (leave.status === "Approved" || leave.status === "Declined") {
      items.push({
        id: `leave-dec-${leave.id}-${leave.status}`,
        title: `Leave request ${leave.status.toLowerCase()}`,
        detail: `${formatDateRangeKeys(leave.requestedStart, leave.requestedEnd)}${
          leave.decisionNote ? ` · ${leave.decisionNote}` : ""
        }`,
        timestamp: leave.decidedAt || leave.submittedAt,
        tone: leave.status === "Approved" ? "success" : "danger",
        actionTarget: { route: "module-calendar" },
      })
    }
  }

  return items.sort(
    (a, b) => Date.parse(b.timestamp || "0") - Date.parse(a.timestamp || "0"),
  )
}

export function getProductionRosterForJob(
  job: FabricationJob,
  order: WarehouseOrderRequest,
): { crewAccountId?: number; crewEmail: string; crewName: string; role: string }[] {
  const nameMap = new Map<string, string>()
  for (const r of order.eventRoster ?? []) {
    if (!r.removedAt) nameMap.set(normalizeEmail(r.crewEmail), r.crewName)
  }
  for (const a of job.assignments ?? []) {
    nameMap.set(normalizeEmail(a.crewEmail), a.crewName)
  }
  const emails = new Set<string>()
  for (const e of job.participantEmails ?? []) emails.add(normalizeEmail(e))
  for (const e of job.assignedCrewEmails ?? []) emails.add(normalizeEmail(e))
  for (const a of job.assignments ?? []) emails.add(normalizeEmail(a.crewEmail))
  for (const s of job.schedules ?? []) {
    if (s.status === "scheduled") emails.add(normalizeEmail(s.crewEmail))
  }
  const lead = normalizeEmail(job.productionLeadEmail ?? job.inheritedLeadEmail)
  if (lead) {
    emails.add(lead)
    if (!nameMap.has(lead)) {
      nameMap.set(lead, job.productionLeadName || job.inheritedLeadName || lead)
    }
  }

  return Array.from(emails)
    .filter(Boolean)
    .map((email) => ({
      crewAccountId: resolveOpsEmailAccountId(email),
      crewEmail: email,
      crewName: nameMap.get(email) || email,
      role: email === lead ? "Production Team Lead" : "Production Crew",
    }))
    .sort((a, b) =>
      a.crewEmail === lead
        ? -1
        : b.crewEmail === lead
          ? 1
          : a.crewName.localeCompare(b.crewName),
    )
}

export function getOnsiteRosterForEvent(
  order: WarehouseOrderRequest,
): { crewAccountId?: number; crewEmail: string; crewName: string; role: string }[] {
  const nameMap = new Map<string, string>()
  for (const r of order.eventRoster ?? []) {
    if (!r.removedAt) nameMap.set(normalizeEmail(r.crewEmail), r.crewName)
  }
  for (const a of order.eventAssignments ?? []) {
    nameMap.set(normalizeEmail(a.crewEmail), a.crewName)
  }
  for (const a of order.crewAssignments ?? []) {
    nameMap.set(normalizeEmail(a.crewEmail), a.crewName)
  }
  const lead = normalizeEmail(order.teamLeadEmail)
  if (lead && !nameMap.has(lead)) {
    nameMap.set(lead, order.teamLeadName || lead)
  }
  const emails = new Set<string>(nameMap.keys())
  for (const s of order.eventSchedules ?? []) {
    if (s.status === "scheduled") {
      const e = normalizeEmail(s.crewEmail)
      if (e) {
        emails.add(e)
        if (!nameMap.has(e) && s.crewName) nameMap.set(e, s.crewName)
      }
    }
  }

  return Array.from(emails)
    .filter(Boolean)
    .map((email) => ({
      crewAccountId: resolveOpsEmailAccountId(email),
      crewEmail: email,
      crewName: nameMap.get(email) || email,
      role: email === lead ? "Onsite Event Lead" : "Onsite Crew",
    }))
    .sort((a, b) =>
      a.crewEmail === lead
        ? -1
        : b.crewEmail === lead
          ? 1
          : a.crewName.localeCompare(b.crewName),
    )
}

export async function compressImageToDataUrl(
  file: File,
  maxDim = 960,
  quality = 0.72,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error("Could not read file."))
    reader.onload = () => {
      const src = typeof reader.result === "string" ? reader.result : ""
      if (!src) {
        reject(new Error("Empty image data."))
        return
      }
      const img = new Image()
      img.onerror = () => reject(new Error("Choose a readable photo."))
      img.onload = () => {
        try {
          const scale = Math.min(
            1,
            maxDim / Math.max(img.width || 1, img.height || 1),
          )
          const w = Math.max(1, Math.round(img.width * scale))
          const h = Math.max(1, Math.round(img.height * scale))
          const canvas = document.createElement("canvas")
          canvas.width = w
          canvas.height = h
          const ctx = canvas.getContext("2d")
          if (!ctx) {
            resolve(src)
            return
          }
          ctx.drawImage(img, 0, 0, w, h)
          resolve(canvas.toDataURL("image/jpeg", quality))
        } catch {
          resolve(src)
        }
      }
      img.src = src
    }
    reader.readAsDataURL(file)
  })
}

function notificationReadKey(actorOrEmail: string | AccountIdentityRef): string | null {
  const id = normalizeAccountId(toActorIdentityRef(actorOrEmail).accountId)
  if (id !== null) return `lumiere.gc.notificationsRead.v2:${id}`
  return null
}

export function getNotificationReadSet(actorOrEmail: string | AccountIdentityRef): Set<string> {
  if (typeof window === "undefined") return new Set()
  const key = notificationReadKey(actorOrEmail)
  if (!key) return new Set()
  try {
    const raw = window.localStorage.getItem(key)
    const arr = raw ? (JSON.parse(raw) as string[]) : []
    return new Set(Array.isArray(arr) ? arr : [])
  } catch {
    return new Set()
  }
}

export function saveNotificationReadSet(
  actorOrEmail: string | AccountIdentityRef,
  ids: ReadonlySet<string>,
) {
  const key = notificationReadKey(actorOrEmail)
  if (!key || typeof window === "undefined") return
  try {
    window.localStorage.setItem(key, JSON.stringify(Array.from(ids)))
    window.dispatchEvent(new Event("crew:read"))
  } catch {
    // ignore storage quota errors
  }
}
