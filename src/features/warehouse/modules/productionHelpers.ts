import {
  DEFAULT_PRODUCTIVE_HOURS_PER_DAY,
  calculateJobEstimatedLaborHours,
  computeProductionDeadlineDateKey,
  type AfterShiftPhoto,
  type FabricationJob,
  type OperationsStoreState,
  type WarehouseOrderRequest,
} from "../../../operations/store"
import {
  extractManilaDateKey,
  getEventPlanningStatus,
  getManilaTodayKey,
  getOnsiteGuestRange,
  inclusiveManilaDays,
  shiftManilaDateKey,
} from "./crewSchedulingUtils"

export type V0AssetStatus =
  | "Unscheduled"
  | "In production"
  | "Awaiting verification"
  | "Rework"
  | "Verified"

export const ASSET_STATUS_LABELS: Record<V0AssetStatus | "Behind", string> = {
  Unscheduled: "Not scheduled",
  "In production": "In progress",
  "Awaiting verification": "Waiting for checking",
  Rework: "Needs fixing",
  Verified: "Approved",
  Behind: "Behind schedule",
}

export function getV0AssetStatus(job: FabricationJob): V0AssetStatus {
  if (job.status === "Ready to Load") return "Verified"
  if (job.status === "Awaiting Verification") return "Awaiting verification"
  const hasOpenCorrection = (job.correctionRequests ?? []).some(
    (c) => !c.resolvedAt,
  )
  if (job.status === "Needs Correction" || hasOpenCorrection) return "Rework"
  if (
    job.productionWindow?.confirmed ||
    job.status === "In Production" ||
    job.status === "Assigned"
  ) {
    return "In production"
  }
  return "Unscheduled"
}

export function getAssetStatusTone(
  status: V0AssetStatus | "Behind",
): "success" | "info" | "danger" | "warning" | "neutral" {
  if (status === "Verified") return "success"
  if (status === "Awaiting verification") return "info"
  if (status === "Rework" || status === "Behind") return "danger"
  if (status === "In production") return "warning"
  return "neutral"
}

export function getEventProductionBounds(
  order: WarehouseOrderRequest | undefined,
  jobs: ReadonlyArray<FabricationJob>,
): {
  eventDate: string
  receivedDate: string
  deadlineDate: string
  startDate: string | null
  hasConfirmedPlan: boolean
  days: number
} {
  const today = getManilaTodayKey()
  const eventDate =
    extractManilaDateKey(order?.startDateTime) ||
    jobs.find((j) => j.productionWindow?.deadlineDate)?.productionWindow
      ?.deadlineDate ||
    today
  const receivedDate =
    extractManilaDateKey(order?.approvedAt) ||
    extractManilaDateKey(jobs[0]?.updatedAt) ||
    today
  const explicitDeadline = jobs.find((j) => j.productionWindow?.deadlineDate)
    ?.productionWindow?.deadlineDate
  const deadlineDate =
    explicitDeadline || computeProductionDeadlineDateKey(eventDate)

  const confirmedStarts = jobs
    .filter((j) => j.productionWindow?.startDate)
    .map((j) => j.productionWindow!.startDate)
    .sort()
  const startDate = confirmedStarts[0] ?? null
  const hasConfirmedPlan =
    jobs.length > 0 && jobs.every((j) => Boolean(j.productionWindow?.confirmed))
  const days = startDate
    ? Math.max(1, inclusiveManilaDays(startDate, deadlineDate))
    : 1

  return {
    eventDate,
    receivedDate,
    deadlineDate,
    startDate,
    hasConfirmedPlan,
    days,
  }
}

export function getJobLaborMetrics(
  job: FabricationJob,
  productionDays: number,
): {
  perItemDisplayHours: number | null
  basis: "per-unit" | "complete-set"
  totalHours: number
  minCrew: number
  neededCrew: number
} {
  const est =
    job.estimatedHoursPerUnitOrSet ?? job.spec.estimatedHoursPerUnitOrSet
  const basis = job.estimateBasis ?? job.spec.estimateBasis ?? "per-unit"
  const calc = calculateJobEstimatedLaborHours({
    requestedQty: job.spec.requestedQty,
    estimatedHoursPerUnitOrSet: est,
    estimateBasis: basis,
  })
  const totalHours = calc.ok ? calc.totalEstimatedLaborHours : 0
  const minCrew = Math.max(1, job.spec.defaultSharedShiftMinCrew ?? 1)
  const safeDays = Math.max(1, productionDays)
  const byHours = Math.max(
    1,
    Math.ceil(totalHours / (DEFAULT_PRODUCTIVE_HOURS_PER_DAY * safeDays)),
  )
  const perItemDisplayHours =
    est !== undefined && est > 0
      ? basis === "complete-set" && job.spec.requestedQty > 1
        ? Math.round((est / job.spec.requestedQty) * 100) / 100
        : est
      : null

  return {
    perItemDisplayHours,
    basis,
    totalHours,
    minCrew,
    neededCrew: Math.max(byHours, minCrew),
  }
}

export function getJobProgressMetrics(job: FabricationJob): {
  requestedQty: number
  submittedQty: number
  verifiedQty: number
  submittedPct: number
  verifiedPct: number
} {
  const requestedQty = Math.max(1, job.spec.requestedQty)
  const isVerified = job.status === "Ready to Load" || Boolean(job.approval)
  const verifiedQty = isVerified ? requestedQty : 0

  let submittedQty = 0
  let submittedPct = 0
  const latestSub = job.submissions?.[job.submissions.length - 1]
  if (isVerified) {
    submittedQty = requestedQty
    submittedPct = 100
  } else if (job.completedQty > 0) {
    submittedQty = Math.min(requestedQty, job.completedQty)
    submittedPct = Math.round((submittedQty / requestedQty) * 100)
  } else if (latestSub && latestSub.completedQty > 0) {
    submittedQty = Math.min(requestedQty, latestSub.completedQty)
    submittedPct = Math.round((submittedQty / requestedQty) * 100)
  } else if (job.progressPercent > 0) {
    submittedPct = Math.min(100, Math.round(job.progressPercent))
    submittedQty = Math.round((submittedPct / 100) * requestedQty)
  } else {
    const loggedPcts = [
      ...(job.contributions ?? []).map((c) => c.progressPercent ?? 0),
      ...(job.assignments ?? []).map((a) => a.progressPercent ?? 0),
    ]
    const maxPct = loggedPcts.length > 0 ? Math.max(...loggedPcts) : 0
    if (maxPct > 0) {
      submittedPct = Math.min(100, Math.round(maxPct))
      submittedQty = Math.round((submittedPct / 100) * requestedQty)
    }
  }

  const verifiedPct = Math.round((verifiedQty / requestedQty) * 100)
  return {
    requestedQty,
    submittedQty,
    verifiedQty,
    submittedPct,
    verifiedPct,
  }
}

export function getEventWeightedProgress(
  jobs: ReadonlyArray<FabricationJob>,
  productionDays: number,
): { submitted: number; verified: number } {
  if (jobs.length === 0) return { submitted: 0, verified: 0 }
  let totalWeight = 0
  let weightedSub = 0
  let weightedVer = 0

  for (const job of jobs) {
    const labor = getJobLaborMetrics(job, productionDays)
    const prog = getJobProgressMetrics(job)
    const weight = labor.totalHours > 0 ? labor.totalHours : job.spec.requestedQty
    totalWeight += weight
    weightedSub += weight * (prog.submittedPct / 100)
    weightedVer += weight * (prog.verifiedPct / 100)
  }

  if (totalWeight <= 0) return { submitted: 0, verified: 0 }
  return {
    submitted: Math.round((weightedSub / totalWeight) * 100),
    verified: Math.round((weightedVer / totalWeight) * 100),
  }
}

export function manilaDaysBetween(fromKey: string, toKey: string): number {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(fromKey) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(toKey)
  ) {
    return 0
  }
  const a = new Date(`${fromKey}T12:00:00+08:00`).getTime()
  const b = new Date(`${toKey}T12:00:00+08:00`).getTime()
  return Math.round((b - a) / 86_400_000)
}

export function getExpectedProgress(
  startDate: string | null,
  productionDays: number,
  todayKey: string,
): number {
  if (!startDate) return 0
  const elapsed = manilaDaysBetween(startDate, todayKey)
  return Math.min(
    100,
    Math.max(0, Math.round((elapsed / Math.max(1, productionDays)) * 100)),
  )
}

export function getUpdateIntervalDays(productionDays: number): number {
  return Math.max(1, Math.min(3, Math.floor(Math.max(1, productionDays) / 2)))
}

export function getLatestProductionUpdateDate(
  job: FabricationJob,
  afterShiftPhotos: ReadonlyArray<AfterShiftPhoto>,
): string | null {
  const dates: string[] = []
  for (const sub of job.submissions ?? []) {
    dates.push(extractManilaDateKey(sub.submittedAt))
  }
  for (const rep of job.groupProgressReports ?? []) {
    dates.push(rep.manilaDate || extractManilaDateKey(rep.submittedAt))
  }
  for (const log of job.contributions ?? []) {
    dates.push(log.manilaDate || extractManilaDateKey(log.submittedAt))
  }
  for (const photo of afterShiftPhotos) {
    if (
      photo.fabricationJobId === job.id ||
      job.linkedShiftPhotoIds.includes(photo.id)
    ) {
      dates.push(extractManilaDateKey(photo.submittedAt))
    }
  }
  const valid = dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()
  return valid.length > 0 ? valid[valid.length - 1] : null
}

export function isJobBehindSchedule(
  job: FabricationJob,
  startDate: string | null,
  productionDays: number,
  todayKey: string,
): boolean {
  if (!startDate || job.status === "Ready to Load") return false
  const expected = getExpectedProgress(startDate, productionDays, todayKey)
  const { submittedPct } = getJobProgressMetrics(job)
  return submittedPct < expected - 10
}

export function doesJobNeedUpdate(
  job: FabricationJob,
  startDate: string | null,
  productionDays: number,
  todayKey: string,
  afterShiftPhotos: ReadonlyArray<AfterShiftPhoto>,
): { needsUpdate: boolean; daysSinceUpdate: number; nextNoticeDate: string } {
  const interval = getUpdateIntervalDays(productionDays)
  const latestDate = getLatestProductionUpdateDate(job, afterShiftPhotos)
  const anchor = latestDate || startDate || todayKey
  const nextNoticeDate = shiftManilaDateKey(anchor, interval)
  if (!startDate || job.status === "Ready to Load") {
    return { needsUpdate: false, daysSinceUpdate: 0, nextNoticeDate }
  }
  const elapsed = manilaDaysBetween(anchor, todayKey)
  return {
    needsUpdate: elapsed >= interval,
    daysSinceUpdate: Math.max(0, elapsed),
    nextNoticeDate,
  }
}

export function getEventTeamCapacitySize(
  order: WarehouseOrderRequest | undefined,
  jobs: ReadonlyArray<FabricationJob>,
  productionDays: number,
): number {
  const assignedProd = new Set<string>()
  let totalHours = 0
  let maxNeeded = 0
  for (const j of jobs) {
    const labor = getJobLaborMetrics(j, productionDays)
    totalHours += labor.totalHours
    maxNeeded = Math.max(maxNeeded, labor.neededCrew)
    for (const email of j.participantEmails ?? j.assignedCrewEmails ?? []) {
      assignedProd.add(email.toLowerCase())
    }
  }
  const combinedProdNeeded =
    jobs.length === 0
      ? 0
      : Math.max(
          maxNeeded,
          Math.ceil(
            totalHours / (DEFAULT_PRODUCTIVE_HOURS_PER_DAY * Math.max(1, productionDays)),
          ),
        )
  const activeRosterCount = (order?.eventRoster ?? []).filter(
    (r) => !r.removedAt,
  ).length
  const onsiteGuestMin = order ? getOnsiteGuestRange(order.pax).minCrew : 0
  const prodCount =
    assignedProd.size > 0 ? assignedProd.size : combinedProdNeeded
  const onsiteCount =
    activeRosterCount > prodCount
      ? activeRosterCount - prodCount
      : onsiteGuestMin
  return prodCount + onsiteCount
}

export function getEventCrewDisplayStatus(
  order: WarehouseOrderRequest | undefined,
  jobs: ReadonlyArray<FabricationJob>,
): {
  label: "Confirmed" | "Crew generated" | "Received"
  tone: "success" | "info" | "neutral"
} {
  if (!order) {
    const allConfirmed =
      jobs.length > 0 && jobs.every((j) => Boolean(j.productionWindow?.confirmed))
    return allConfirmed
      ? { label: "Confirmed", tone: "success" }
      : { label: "Received", tone: "neutral" }
  }
  const status = getEventPlanningStatus(order, jobs)
  if (status === "Confirmed") return { label: "Confirmed", tone: "success" }
  if (status === "Planned") return { label: "Crew generated", tone: "info" }
  return { label: "Received", tone: "neutral" }
}

export type ProductionTimelineUpdate = {
  id: string
  source: string
  statusLabel: string
  statusTone: "success" | "info" | "danger" | "warning" | "neutral"
  submittedAt: string
  summary: string
  note?: string
  photos: string[]
}

export function getJobSubmissionHistory(
  job: FabricationJob,
): ProductionTimelineUpdate[] {
  const items: ProductionTimelineUpdate[] = []

  for (const sub of job.submissions ?? []) {
    const isApproved =
      job.approval?.submissionId === sub.id ||
      (job.status === "Ready to Load" &&
        sub.id === job.submissions?.[job.submissions.length - 1]?.id)
    const matchingCorr = (job.correctionRequests ?? []).find(
      (c) =>
        c.resolvedBySubmissionId === sub.id ||
        c.requestedAt > sub.submittedAt,
    )
    const statusLabel = isApproved
      ? "Approved"
      : matchingCorr && job.status !== "Awaiting Verification"
        ? "Sent back"
        : "Waiting for checking"
    const statusTone = isApproved
      ? "success"
      : statusLabel === "Sent back"
        ? "danger"
        : "info"
    items.push({
      id: `sub-${sub.id}`,
      source: "Production update",
      statusLabel,
      statusTone,
      submittedAt: sub.submittedAt,
      summary: `${sub.completedQty} of ${job.spec.requestedQty} ${job.spec.requestedQty === 1 ? "item" : "items"} finished · ${sub.photoUrls.length} photo${sub.photoUrls.length === 1 ? "" : "s"}`,
      photos: sub.photoUrls,
    })
  }

  return items.sort(
    (a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt),
  )
}

export function getJobUpdateHistory(
  job: FabricationJob,
  state: OperationsStoreState,
): ProductionTimelineUpdate[] {
  const items: ProductionTimelineUpdate[] = []

  for (const sub of job.submissions ?? []) {
    const isApproved =
      job.approval?.submissionId === sub.id ||
      (job.status === "Ready to Load" &&
        sub.id === job.submissions?.[job.submissions.length - 1]?.id)
    const matchingCorr = (job.correctionRequests ?? []).find(
      (c) =>
        c.resolvedBySubmissionId === sub.id ||
        c.requestedAt > sub.submittedAt,
    )
    const statusLabel = isApproved
      ? "Approved"
      : matchingCorr && job.status !== "Awaiting Verification"
        ? "Sent back"
        : "Waiting for checking"
    const statusTone = isApproved
      ? "success"
      : statusLabel === "Sent back"
        ? "danger"
        : "info"
    items.push({
      id: `sub-${sub.id}`,
      source: sub.isCorrectionResubmission
        ? `Correction resubmission (Round ${sub.round})`
        : `Production update (Round ${sub.round})`,
      statusLabel,
      statusTone,
      submittedAt: sub.submittedAt,
      summary: `${sub.completedQty} of ${job.spec.requestedQty} items finished · ${sub.photoUrls.length} photo${sub.photoUrls.length === 1 ? "" : "s"}`,
      note: sub.summary,
      photos: sub.photoUrls,
    })
  }

  for (const corr of job.correctionRequests ?? []) {
    items.push({
      id: `corr-${corr.id}`,
      source: `Correction request (Round ${corr.round})`,
      statusLabel: corr.resolvedAt ? "Resolved" : "Needs fixing",
      statusTone: corr.resolvedAt ? "neutral" : "danger",
      submittedAt: corr.requestedAt,
      summary: `Sent back by ${corr.requestedByName}`,
      note: corr.explanation,
      photos: corr.referencePhotoUrls,
    })
  }

  for (const rep of job.groupProgressReports ?? []) {
    items.push({
      id: `grp-${rep.id}`,
      source: "Daily progress update",
      statusLabel: "Progress logged",
      statusTone: "warning",
      submittedAt: rep.submittedAt,
      summary: `${rep.submittedByLeadName} · ${rep.photoUrls.length} photo${rep.photoUrls.length === 1 ? "" : "s"}`,
      note: rep.summary,
      photos: rep.photoUrls,
    })
  }

  for (const log of job.contributions ?? []) {
    items.push({
      id: `log-${log.id}`,
      source: "Worker contribution log",
      statusLabel: log.attendance,
      statusTone:
        log.attendance === "Present"
          ? "success"
          : log.attendance === "Partial"
            ? "warning"
            : "danger",
      submittedAt: log.submittedAt,
      summary: `${log.crewName} · ${log.actualProductiveHours}h logged${log.progressPercent !== undefined ? ` (${log.progressPercent}%)` : ""}`,
      note: log.blockerReason
        ? `${log.contributionSummary} (Blocker: ${log.blockerReason})`
        : log.contributionSummary,
      photos: log.photoUrls,
    })
  }

  const linkedPhotos = state.afterShiftPhotos.filter(
    (p) =>
      p.fabricationJobId === job.id || job.linkedShiftPhotoIds.includes(p.id),
  )
  for (const p of linkedPhotos) {
    items.push({
      id: `photo-${p.id}`,
      source: "After-shift photo",
      statusLabel: "Photo evidence",
      statusTone: "neutral",
      submittedAt: p.submittedAt,
      summary: `${p.submittedByName} · ${p.shiftLabel}`,
      note: p.caption,
      photos: p.photoUrl ? [p.photoUrl] : [],
    })
  }

  return items.sort(
    (a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt),
  )
}

