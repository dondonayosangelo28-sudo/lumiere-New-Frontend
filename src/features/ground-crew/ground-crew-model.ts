import { MANILA_TIME_ZONE } from '../../auth/manilaTime'
import { useNotify as useRawNotify } from '../../components/ui/Notifications'
import {
  getEventManifestLines,
  getOperationsPersistenceWarning,
  OPERATIONS_PERSISTENCE_WARNING_TEXT,
} from '../../operations/store'
import type {
  FabricationJob,
  LeaveLetterRecord,
  OperationsStoreState,
  ShiftScheduleWindow,
  WarehouseOrderRequest,
} from '../../operations/types'

export type OnsiteStageKey = 'loading' | 'arrival' | 'pullout' | 'return-audit'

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
  myAssignments: NonNullable<FabricationJob['assignments']>
  mySchedules: ShiftScheduleWindow[]
  roleLabel: 'Production Team Lead' | 'Production Crew'
}

export type EventScopeInfo = {
  order: WarehouseOrderRequest
  assignedJobs: JobScopeInfo[]
  hasProduction: boolean
  isProductionLeadOnAnyJob: boolean
  hasOnsite: boolean
  isOnsiteLead: boolean
  isRosterOnly: boolean
  myOnsiteDuties: NonNullable<WarehouseOrderRequest['eventAssignments']>
  myLegacyAssignments: WarehouseOrderRequest['crewAssignments']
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
  tone: 'info' | 'warning' | 'success' | 'danger'
  actionTarget?: {
    route: string
    eventId?: string
    jobId?: string
    op?: OnsiteStageKey | 'event' | 'evidence'
  }
}

export type CalendarDayEntry = {
  id: string
  dateKey: string
  kind: 'Production' | 'Onsite' | 'Event' | 'Leave'
  title: string
  subtitle: string
  timeLabel?: string
  eventId?: string
  jobId?: string
  hours?: number
  statusLabel?: string
}

export function normalizeEmail(email: unknown): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : ''
}

export function getManilaTodayKey(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: MANILA_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

export function toManilaDateKey(input?: string | null): string {
  if (!input) return ''
  const raw = input.trim()
  if (!raw) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(raw)) return raw.slice(0, 10)
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) return ''
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: MANILA_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().slice(0, 10)
  }
}

export function addDaysToKey(dateKey: string, delta: number): string {
  const [y, m, d] = dateKey.split('-').map(Number)
  if (!y || !m || !d) return dateKey
  const utc = new Date(Date.UTC(y, m - 1, d + delta, 12, 0, 0))
  return utc.toISOString().slice(0, 10)
}

export function formatShortDateKey(dateKey: string): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  return new Intl.DateTimeFormat('en-US', {
    timeZone: MANILA_TIME_ZONE,
    month: 'short',
    day: 'numeric',
  }).format(d)
}

export function formatLongDateKey(dateKey: string): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey
  const d = new Date(`${dateKey}T12:00:00+08:00`)
  return new Intl.DateTimeFormat('en-US', {
    timeZone: MANILA_TIME_ZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(d)
}

export function formatDateRangeKeys(startKey: string, endKey: string): string {
  if (!startKey) return 'Schedule TBD'
  if (!endKey || startKey === endKey) return formatShortDateKey(startKey)
  return `${formatShortDateKey(startKey)} - ${formatShortDateKey(endKey)}`
}

export function formatManilaTimeRange(startIsoOrLocal: string, endIsoOrLocal: string): string {
  const fmt = (val: string) => {
    const raw = val.trim()
    if (!raw) return ''
    const hasTz = /[zZ]$|[+-]\d{2}:\d{2}$/.test(raw)
    const date = new Date(hasTz ? raw : `${raw.length === 16 ? `${raw}:00` : raw}+08:00`)
    if (Number.isNaN(date.getTime())) return raw
    return new Intl.DateTimeFormat('en-US', {
      timeZone: MANILA_TIME_ZONE,
      hour: 'numeric',
      minute: '2-digit',
    }).format(date)
  }
  const s = fmt(startIsoOrLocal)
  const e = fmt(endIsoOrLocal)
  if (s && e) return `${s} - ${e}`
  return s || e || 'Scheduled shift'
}

export function isWorkerAssignedToProductionJob(job: FabricationJob, workerEmail: string): boolean {
  const email = normalizeEmail(workerEmail)
  if (!email) return false
  if (
    (job.assignments ?? []).some((a) => normalizeEmail(a.crewEmail) === email) ||
    (job.participantEmails ?? []).some((e) => normalizeEmail(e) === email) ||
    (job.assignedCrewEmails ?? []).some((e) => normalizeEmail(e) === email) ||
    (job.schedules ?? []).some((s) => s.status === 'scheduled' && normalizeEmail(s.crewEmail) === email)
  ) {
    return true
  }
  const mode = job.assignmentMode ?? 'group'
  const participants = job.participantEmails?.length ? job.participantEmails : job.assignedCrewEmails
  if (mode === 'individual' && participants.length <= 1) {
    return false
  }
  return normalizeEmail(job.productionLeadEmail ?? job.inheritedLeadEmail) === email
}

export function isProductionLeadForJob(job: FabricationJob, workerEmail: string): boolean {
  const email = normalizeEmail(workerEmail)
  if (!email) return false
  const lead = normalizeEmail(job.productionLeadEmail ?? job.inheritedLeadEmail)
  return Boolean(lead) && lead === email
}

export function canSubmitJobVerificationForWorker(job: FabricationJob, workerEmail: string): boolean {
  const email = normalizeEmail(workerEmail)
  if (!email) return false
  const mode = job.assignmentMode ?? 'group'
  const lead = normalizeEmail(job.productionLeadEmail ?? job.inheritedLeadEmail)
  const participants = (job.participantEmails?.length ? job.participantEmails : job.assignedCrewEmails).map(normalizeEmail)
  if (mode === 'group') return Boolean(lead) && lead === email
  if (participants.length > 1) return Boolean(lead) && lead === email
  if (participants.length === 1) return participants[0] === email
  return false
}

export function getJobScope(job: FabricationJob, order: WarehouseOrderRequest, workerEmail: string): JobScopeInfo {
  const email = normalizeEmail(workerEmail)
  const assigned = isWorkerAssignedToProductionJob(job, email)
  const isLead = isProductionLeadForJob(job, email)
  const mode = job.assignmentMode ?? 'group'
  return {
    job,
    order,
    assigned,
    isProductionLead: isLead,
    canSubmitVerification: canSubmitJobVerificationForWorker(job, email),
    canSubmitGroupReport: mode === 'group' && isLead,
    myAssignments: (job.assignments ?? []).filter((a) => normalizeEmail(a.crewEmail) === email),
    mySchedules: (job.schedules ?? []).filter((s) => s.status === 'scheduled' && normalizeEmail(s.crewEmail) === email),
    roleLabel: isLead ? 'Production Team Lead' : 'Production Crew',
  }
}

export function getEventScope(state: OperationsStoreState, order: WarehouseOrderRequest, workerEmail: string): EventScopeInfo | null {
  const email = normalizeEmail(workerEmail)
  if (!email) return null

  const assignedJobs = state.fabricationJobs
    .filter((j) => j.eventId === order.eventId)
    .map((j) => getJobScope(j, order, email))
    .filter((js) => js.assigned)

  const isOnsiteLead = normalizeEmail(order.teamLeadEmail) === email
  const myOnsiteDuties = (order.eventAssignments ?? []).filter((a) => normalizeEmail(a.crewEmail) === email)
  const myLegacyAssignments = order.crewAssignments.filter((a) => normalizeEmail(a.crewEmail) === email)
  const myOnsiteSchedules = (order.eventSchedules ?? []).filter(
    (s) => s.status === 'scheduled' && normalizeEmail(s.crewEmail) === email,
  )
  const onActiveRoster = (order.eventRoster ?? []).some(
    (r) => !r.removedAt && normalizeEmail(r.crewEmail) === email,
  )

  const hasExplicitOnsite =
    isOnsiteLead ||
    myOnsiteDuties.length > 0 ||
    myLegacyAssignments.length > 0 ||
    myOnsiteSchedules.length > 0

  const hasProduction = assignedJobs.length > 0
  // Preserve visibility for workers added to an event roster prior to onsite shift creation,
  // while keeping production-only participants (whose eventRoster membership is solely to satisfy crew-plan validation) scoped to Production.
  const hasOnsite = hasExplicitOnsite || (onActiveRoster && !hasProduction)

  if (!hasProduction && !hasOnsite) return null

  const hasTransitBatch = (order.dispatchBatches ?? []).some(
    (b) =>
      !b.deletedAt &&
      b.stage !== 'Cancelled' &&
      b.direction === 'outbound' &&
      ['Outbound in transit', 'In Transit', 'Delivered', 'Return loading', 'Return in transit', 'Returned'].includes(b.stage),
  )

  return {
    order,
    assignedJobs,
    hasProduction,
    isProductionLeadOnAnyJob: assignedJobs.some((j) => j.isProductionLead),
    hasOnsite,
    isOnsiteLead,
    isRosterOnly: onActiveRoster && !hasProduction && !hasExplicitOnsite,
    myOnsiteDuties,
    myLegacyAssignments,
    myOnsiteSchedules,
    stageStatus: {
      loadingDone: Boolean(order.loadingChecklist && order.outboundDeparture),
      departedWarehouse: Boolean(order.outboundDeparture || hasTransitBatch),
      arrivalDone: Boolean(order.venueArrival),
      pulloutDone: Boolean(order.postEventPullOut),
      returnArrivalDone: Boolean(order.warehouseArrival),
      returnChecklistDone: Boolean(order.returnChecklist),
    },
    eventStartDate: toManilaDateKey(order.startDateTime),
    eventEndDate: toManilaDateKey(order.endDateTime) || toManilaDateKey(order.startDateTime),
  }
}

export function getGroundCrewWorkspaceData(state: OperationsStoreState, workerEmail: string) {
  const email = normalizeEmail(workerEmail)
  const eventScopes = state.orderRequests
    .map((order) => getEventScope(state, order, email))
    .filter((s): s is EventScopeInfo => Boolean(s))
    .sort((a, b) => a.eventStartDate.localeCompare(b.eventStartDate))

  const allAssignedJobs = eventScopes.flatMap((es) => es.assignedJobs)

  const hasProductionLead = allAssignedJobs.some((j) => j.isProductionLead)
  const hasProductionCrew = allAssignedJobs.some((j) => !j.isProductionLead)
  const hasOnsiteLead = eventScopes.some((e) => e.isOnsiteLead)
  const hasOnsiteCrew = eventScopes.some((e) => e.hasOnsite && !e.isOnsiteLead)

  const parts: string[] = []
  if (hasProductionLead) parts.push('Production Team Lead')
  else if (hasProductionCrew) parts.push('Production Crew')
  if (hasOnsiteLead) parts.push('Onsite Event Lead')
  else if (hasOnsiteCrew) parts.push('Onsite Crew')

  const capabilitySummary: CrewRoleCapabilitySummary = {
    hasProductionCrew: hasProductionCrew || hasProductionLead,
    hasProductionLead,
    hasOnsiteCrew: hasOnsiteCrew || hasOnsiteLead,
    hasOnsiteLead,
    label: parts.length > 0 ? parts.join(' + ') : 'Unassigned Ground Crew',
  }

  const todayKey = getManilaTodayKey()
  const calendarByDate = new Map<string, CalendarDayEntry[]>()
  const addCal = (dateKey: string, entry: CalendarDayEntry) => {
    if (!dateKey) return
    const existing = calendarByDate.get(dateKey) ?? []
    if (!existing.some((x) => x.id === entry.id)) {
      calendarByDate.set(dateKey, [...existing, entry])
    }
  }

  for (const es of eventScopes) {
    for (const js of es.assignedJobs) {
      for (const shift of js.mySchedules) {
        const days = Object.keys(shift.dailyProductiveHoursByManilaDate ?? {})
        const effectiveDays = days.length > 0 ? days : [toManilaDateKey(shift.startDateTime)].filter(Boolean)
        for (const dk of effectiveDays) {
          addCal(dk, {
            id: `prod-shift-${shift.id}-${dk}`,
            dateKey: dk,
            kind: 'Production',
            title: `${js.job.spec.name}`,
            subtitle: `${es.order.eventTitle} · ${js.roleLabel}`,
            timeLabel: formatManilaTimeRange(shift.startDateTime, shift.endDateTime),
            eventId: es.order.eventId,
            jobId: js.job.id,
            hours: shift.dailyProductiveHoursByManilaDate?.[dk] ?? shift.plannedProductiveHours,
            statusLabel: js.job.status,
          })
        }
      }
      if (js.mySchedules.length === 0 && js.job.productionWindow?.startDate) {
        addCal(js.job.productionWindow.startDate, {
          id: `prod-win-${js.job.id}-${js.job.productionWindow.startDate}`,
          dateKey: js.job.productionWindow.startDate,
          kind: 'Production',
          title: js.job.spec.name,
          subtitle: `${es.order.eventTitle} · ${js.roleLabel}`,
          timeLabel: `Deadline ${formatShortDateKey(js.job.productionWindow.deadlineDate)}`,
          eventId: es.order.eventId,
          jobId: js.job.id,
          statusLabel: js.job.status,
        })
      }
    }

    for (const shift of es.myOnsiteSchedules) {
      const days = Object.keys(shift.dailyProductiveHoursByManilaDate ?? {})
      const effectiveDays = days.length > 0 ? days : [toManilaDateKey(shift.startDateTime)].filter(Boolean)
      for (const dk of effectiveDays) {
        const displayActivity = shift.activityType === 'dismantling' ? 'pull-out' : shift.activityType
        addCal(dk, {
          id: `onsite-shift-${shift.id}-${dk}`,
          dateKey: dk,
          kind: 'Onsite',
          title: es.order.eventTitle,
          subtitle: `${es.isOnsiteLead ? 'Onsite Event Lead' : 'Onsite Crew'} · ${displayActivity}`,
          timeLabel: formatManilaTimeRange(shift.startDateTime, shift.endDateTime),
          eventId: es.order.eventId,
          hours: shift.dailyProductiveHoursByManilaDate?.[dk] ?? shift.plannedProductiveHours,
          statusLabel: es.order.venue,
        })
      }
    }

    if (es.hasOnsite && es.myOnsiteSchedules.length === 0 && es.eventStartDate) {
      addCal(es.eventStartDate, {
        id: `onsite-event-${es.order.eventId}-${es.eventStartDate}`,
        dateKey: es.eventStartDate,
        kind: 'Event',
        title: es.order.eventTitle,
        subtitle: `${es.isOnsiteLead ? 'Onsite Event Lead' : 'Onsite Crew'} · ${es.order.venue}`,
        timeLabel: formatManilaTimeRange(es.order.startDateTime, es.order.endDateTime),
        eventId: es.order.eventId,
        statusLabel: es.order.warehouseClosed ? 'Closed' : 'Active',
      })
    }
  }

  const myLeaves = (state.leaveLetters ?? []).filter(
    (l) => normalizeEmail(l.crewEmail) === email,
  )
  for (const leave of myLeaves) {
    const start = leave.startDate || leave.requestedStart
    const end = leave.endDate || leave.requestedEnd || start
    if (!start) continue
    let cur = start
    for (let i = 0; i < 60 && cur <= end; i += 1) {
      addCal(cur, {
        id: `leave-${leave.id}-${cur}`,
        dateKey: cur,
        kind: 'Leave',
        title: `Leave · ${leave.status === 'Waiting for checking' ? 'Pending review' : leave.status}`,
        subtitle: leave.message,
        timeLabel: formatDateRangeKeys(start, end),
        statusLabel: leave.status === 'Waiting for checking' ? 'Pending review' : leave.status,
      })
      cur = addDaysToKey(cur, 1)
    }
  }

  const notifications = buildCrewNotifications(state, eventScopes, myLeaves, email)

  return {
    eventScopes,
    allAssignedJobs,
    capabilitySummary,
    todayKey,
    calendarByDate,
    myLeaves,
    notifications,
  }
}

function buildCrewNotifications(
  state: OperationsStoreState,
  eventScopes: EventScopeInfo[],
  myLeaves: LeaveLetterRecord[],
  email: string,
): CrewNotificationItem[] {
  const items: CrewNotificationItem[] = []

  for (const es of eventScopes) {
    for (const js of es.assignedJobs) {
      const openCorr = (js.job.correctionRequests ?? []).filter((c) => !c.resolvedAt)
      if (openCorr.length > 0 && js.job.status === 'Needs Correction') {
        const latest = openCorr[openCorr.length - 1]!
        items.push({
          id: `corr-${latest.id}`,
          eventId: es.order.eventId,
          jobId: js.job.id,
          title: `Correction requested · ${js.job.spec.name}`,
          detail: latest.explanation,
          timestamp: latest.requestedAt,
          tone: 'warning',
          actionTarget: { route: 'module-events', eventId: es.order.eventId, jobId: js.job.id, op: 'evidence' },
        })
      }
      for (const log of js.job.contributions ?? []) {
        if (normalizeEmail(log.crewEmail) === email && log.status === 'Sent back') {
          items.push({
            id: `sb-job-${log.id}-${log.sentBackAt ?? ''}`,
            eventId: es.order.eventId,
            jobId: js.job.id,
            title: `Attendance sent back · ${js.job.spec.name}`,
            detail: log.sendBackReason || `Sent back on ${log.manilaDate} for correction.`,
            timestamp: log.sentBackAt || log.updatedAt || log.submittedAt,
            tone: 'danger',
            actionTarget: { route: 'module-events', eventId: es.order.eventId, jobId: js.job.id, op: 'evidence' },
          })
        }
      }
    }

    for (const log of es.order.eventContributions ?? []) {
      if (normalizeEmail(log.crewEmail) === email && log.status === 'Sent back') {
        items.push({
          id: `sb-evt-${log.id}-${log.sentBackAt ?? ''}`,
          eventId: es.order.eventId,
          title: `Onsite attendance sent back · ${es.order.eventTitle}`,
          detail: log.sendBackReason || `Sent back on ${log.manilaDate} for correction.`,
          timestamp: log.sentBackAt || log.updatedAt || log.submittedAt,
          tone: 'danger',
          actionTarget: { route: 'module-events', eventId: es.order.eventId, op: 'event' },
        })
      }
    }

    if (es.isOnsiteLead && !es.order.loadingChecklist && !es.order.warehouseClosed) {
      const lines = getEventManifestLines(state, es.order.eventId)
      if (lines.length > 0) {
        items.push({
          id: `lead-load-${es.order.eventId}`,
          eventId: es.order.eventId,
          title: `Loading check ready · ${es.order.eventTitle}`,
          detail: `${lines.length} manifest item(s) released for Dispatch Loading verification.`,
          timestamp: es.order.manifestPreparedAt || es.order.approvedAt,
          tone: 'info',
          actionTarget: { route: 'module-events', eventId: es.order.eventId, op: 'loading' },
        })
      }
    }
  }

  for (const leave of myLeaves) {
    if (leave.status === 'Approved' || leave.status === 'Declined') {
      items.push({
        id: `leave-dec-${leave.id}-${leave.status}`,
        title: `Leave request ${leave.status.toLowerCase()}`,
        detail: `${formatDateRangeKeys(leave.requestedStart, leave.requestedEnd)}${leave.decisionNote ? ` · ${leave.decisionNote}` : ''}`,
        timestamp: leave.decidedAt || leave.submittedAt,
        tone: leave.status === 'Approved' ? 'success' : 'danger',
        actionTarget: { route: 'module-calendar' },
      })
    }
  }

  return items.sort((a, b) => Date.parse(b.timestamp || '0') - Date.parse(a.timestamp || '0'))
}

export function getProductionRosterForJob(
  job: FabricationJob,
  order: WarehouseOrderRequest,
): { crewEmail: string; crewName: string; role: string }[] {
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
    if (s.status === 'scheduled') emails.add(normalizeEmail(s.crewEmail))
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
      crewEmail: email,
      crewName: nameMap.get(email) || email,
      role: email === lead ? 'Production Team Lead' : 'Production Crew',
    }))
    .sort((a, b) => (a.crewEmail === lead ? -1 : b.crewEmail === lead ? 1 : a.crewName.localeCompare(b.crewName)))
}

export function getOnsiteRosterForEvent(
  order: WarehouseOrderRequest,
): { crewEmail: string; crewName: string; role: string }[] {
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
    if (s.status === 'scheduled') {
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
      crewEmail: email,
      crewName: nameMap.get(email) || email,
      role: email === lead ? 'Onsite Event Lead' : 'Onsite Crew',
    }))
    .sort((a, b) => (a.crewEmail === lead ? -1 : b.crewEmail === lead ? 1 : a.crewName.localeCompare(b.crewName)))
}

export function useGroundCrewNotify() {
  const raw = useRawNotify()
  return (text: string) => {
    const warning = getOperationsPersistenceWarning()
    const isErr =
      Boolean(warning) ||
      /cannot|blocked|error|require|only|select|specify|enter|describe|provide|prepare|not found|confirm arrived|not saved|invalid|exceeds/i.test(
        text,
      )
    if (warning && !/not saved/i.test(text)) {
      raw({ tone: 'error', text: OPERATIONS_PERSISTENCE_WARNING_TEXT })
      return
    }
    raw({ tone: isErr ? 'error' : 'success', text })
  }
}

export function notifyGroundCrewResult(
  notify: (text: string) => void,
  res: { ok: boolean; error?: string; savedToStorage?: boolean },
  successText = 'Saved.',
): boolean {
  if (!res.ok) {
    notify(res.error || 'Action failed.')
    return false
  }
  if (res.savedToStorage === false || getOperationsPersistenceWarning()) {
    notify(OPERATIONS_PERSISTENCE_WARNING_TEXT)
    return true
  }
  if (successText) notify(successText)
  return true
}

export const SAMPLE_PROOF_PHOTOS = [
  { label: 'Venue Setup', url: '/event-manager-images/garden.jpg' },
  { label: 'Fabrication Build', url: '/event-manager-images/corporate.jpg' },
  { label: 'Warehouse Loading', url: '/event-manager-images/planning.jpg' },
  { label: 'Chandelier & Decor', url: '/event-manager-images/christmas.jpg' },
]

export async function compressImageToDataUrl(file: File, maxDim = 960, quality = 0.72): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read file.'))
    reader.onload = () => {
      const src = typeof reader.result === 'string' ? reader.result : ''
      if (!src) {
        reject(new Error('Empty image data.'))
        return
      }
      const img = new Image()
      img.onerror = () => resolve(src)
      img.onload = () => {
        try {
          const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1))
          const w = Math.max(1, Math.round(img.width * scale))
          const h = Math.max(1, Math.round(img.height * scale))
          const canvas = document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            resolve(src)
            return
          }
          ctx.drawImage(img, 0, 0, w, h)
          resolve(canvas.toDataURL('image/jpeg', quality))
        } catch {
          resolve(src)
        }
      }
      img.src = src
    }
    reader.readAsDataURL(file)
  })
}

export function getNotificationReadSet(email: string): Set<string> {
  const key = `lumiere.gc.notificationsRead.${normalizeEmail(email)}`
  if (typeof window === 'undefined') return new Set()
  try {
    const raw = window.localStorage.getItem(key)
    const arr = raw ? (JSON.parse(raw) as string[]) : []
    return new Set(Array.isArray(arr) ? arr : [])
  } catch {
    return new Set()
  }
}

export function saveNotificationReadSet(email: string, ids: ReadonlySet<string>) {
  const key = `lumiere.gc.notificationsRead.${normalizeEmail(email)}`
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(key, JSON.stringify(Array.from(ids)))
  } catch {
    // ignore storage quota errors
  }
}
