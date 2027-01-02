import { useEffect, useState, useSyncExternalStore } from "react"
import {
  accountName,
  DEMO_STATE_RESET_EVENT,
  getState,
  readAuthoritativeAuthState,
  subscribe,
} from "../auth/store"
import {
  LUMIERE_LOCK_OPS,
  withOperationsAndAuthLocks,
  withStorageLock,
  type StorageLockContext,
} from "./storage-coordination"
import { recordWorkflowAuditCoordinated, type WorkflowAuditActorInput } from "../auth/crossRoleAudit"
import type { AuditAction, AuditChange, AuditEvent } from "../auth/store"
import {
  getStorageErrorMessage,
  STORAGE_MESSAGES,
  verifiedStorageSetItem,
} from "./storage-errors"
import {
  assets as catalogAssets,
  syncCatalogAssetsFromInventory,
} from "../features/event-manager/model"
import { v51ContractApis } from "./apiClients"
import { validateAndComputeShiftSchedule } from "./staffing-calculator"
import { buildSeedVendors, SEED_RENTAL_VENDOR_IDS } from "./store-vendors"
import { isVenueLocation, SEED_EVENT_VENUE_LOCATIONS } from "./venue-location"
import {
  backfillOperationsAccountIds,
  captureOperationLinks,
  resolveOpsAccountId,
} from "./identity-helpers"
import type {
  AfterShiftPhoto,
  CustomFabricationSpec,
  DispatchBatchRecord,
  EventRosterMember,
  FabricationJob,
  ManifestLineItem,
  MigrationReviewFlag,
  MigrationReviewFlagCode,
  OperationsStoreState,
  StockAllocationLine,
  WarehouseInventoryItem,
  WarehouseOrderRequest,
  WorkerContributionLog,
} from "./types"

export const OPERATIONS_STORAGE_KEY = "lumiere.operations.store.v51"
export const OPERATIONS_EVENT = "lumiere:operations-store-updated"
export const OPERATIONS_PERSISTENCE_WARNING_EVENT =
  "lumiere:operations-persistence-warning"
export const OPERATIONS_PERSISTENCE_WARNING_TEXT =
  "Not saved—changes may be lost on refresh."
export const WAREHOUSE_SELECTED_EVENT_KEY = "lumiere.warehouse.selectedEventId"

export function setWarehouseSelectedEventId(eventId: string) {
  if (typeof window !== "undefined") {
    if (eventId) {
      window.sessionStorage.setItem(WAREHOUSE_SELECTED_EVENT_KEY, eventId)
    } else {
      window.sessionStorage.removeItem(WAREHOUSE_SELECTED_EVENT_KEY)
    }
  }
}

export function getPitchBoardId(projectId?: string | null): string | undefined {
  const trimmed = projectId?.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith("pitch:") || trimmed.startsWith("pitch-draft:")) {
    return trimmed
  }
  return `pitch:${trimmed}`
}

export function getDraftBoardId(draftEventId: string): string {
  return `pitch-draft:${draftEventId}`
}

/**
 * Resolves the canonical mood board comment identifier (`pitch:<projectId>`) for a WarehouseOrderRequest.
 * Never assumes a bare `eventId` is interchangeable with the canonical `boardId`.
 */
export function resolveOrderMoodBoardId(
  order?: { eventId?: string; projectId?: string; moodBoardId?: string } | null,
): string | undefined {
  if (!order) return undefined
  if (order.moodBoardId?.trim()) return getPitchBoardId(order.moodBoardId)
  if (order.projectId?.trim()) return getPitchBoardId(order.projectId)
  return getPitchBoardId(order.eventId)
}

export function getWarehouseSelectedEventId(): string | null {
  if (typeof window === "undefined") return null
  return window.sessionStorage.getItem(WAREHOUSE_SELECTED_EVENT_KEY)
}

export type OpsActor = {
  accountId?: string | number
  email: string
  name: string
  role: string
}

function buildSeedInventory(): WarehouseInventoryItem[] {
  const seedAllocatedByAsset: Record<string, number> = {
    "evtast-0001": 10,
    "evtast-0022": 16,
    "evtast-0010": 8,
    "evtast-0023": 12,
    "evtast-0021": 15,
    "evtast-0020": 30,
  }
  return catalogAssets.slice(0, 23).map((item, index) => {
    const isSeating = item.category === "Furniture"
    const totalStock = Math.max(item.stock ?? 40, isSeating ? 160 : 48)
    const allocatedStock = seedAllocatedByAsset[item.id] ?? 0
    return {
      assetId: item.id,
      assetCode: `AST-${String(index + 1).padStart(4, "0")}`,
      name: item.name,
      category: item.category,
      unit: item.unit,
      image: item.image,
      totalStock,
      availableStock: totalStock - allocatedStock,
      allocatedStock,
      dispatchedStock: 0,
      damagedCount: 0,
      missingCount: 0,
      reorderThreshold: isSeating ? 30 : 8,
    }
  })
}

function ensureFlag(
  flags: MigrationReviewFlag[],
  flag: Omit<MigrationReviewFlag, "id" | "createdAt"> & { id?: string },
  now: string,
): MigrationReviewFlag[] {
  const existing = flags.find(
    (f) => f.code === flag.code && f.targetId === flag.targetId && !f.resolvedAt,
  )
  if (existing) return flags
  const resolvedSame = flags.find(
    (f) => f.code === flag.code && f.targetId === flag.targetId && f.resolvedAt,
  )
  if (resolvedSame) return flags
  return [
    ...flags,
    {
      ...flag,
      id: flag.id ?? `mrf-${flag.code.toLowerCase()}-${flag.targetId}`,
      createdAt: now,
    },
  ]
}

export function hasUnresolvedMigrationFlag(
  flags: ReadonlyArray<MigrationReviewFlag> | undefined,
  code?: MigrationReviewFlagCode,
): boolean {
  if (!flags || flags.length === 0) return false
  return flags.some((f) => !f.resolvedAt && (!code || f.code === code))
}

/**
 * Try to parse a legacy schedule string ONLY if it explicitly contains an ISO local pair
 * like "2026-04-25T07:00 - 2026-04-25T16:00". Free-text strings like
 * "Apr 25, 2026 · 07:00 AM – 11:59 PM" or "08:00 - 18:00" are treated as uncertain
 * and preserved in `legacyScheduleText` for Warehouse review.
 */
function tryParseStrictLegacySchedule(raw: string): {
  startDateTime: string
  endDateTime: string
} | null {
  const m = raw
    .trim()
    .match(
      /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})\s*(?:to|–|-)\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})$/i,
    )
  if (!m) return null
  const check = validateAndComputeShiftSchedule({
    startDateTime: m[1],
    endDateTime: m[2],
  })
  if (!check.ok) return null
  return { startDateTime: m[1], endDateTime: m[2] }
}

/**
 * Non-destructive, repeatable migration for browser-local operations state:
 * - Preserves existing job statuses (never downgrades ongoing `In Production` to `Unassigned`).
 * - Preserves progress, photos, approvals, manifest entries, and history.
 * - Flags missing/unparseable schedules, unconfirmed participants, demo-account assignments,
 *   auto-selected leads, and incomplete verification/approval evidence for Warehouse review.
 * - Labels imported daily photos as legacy evidence without fabricating a finished-work submission.
 */
const BUILTIN_DEFAULT_NAME_RENAME_BY_EMAIL: Record<string, { oldName: string; newName: string }> = {
  "admin@demo.com": { oldName: "Demo System Admin", newName: "System Admin" },
  "executive@demo.com": { oldName: "Demo Executive", newName: "Executive" },
  "eventmanager@demo.com": { oldName: "Demo Event Manager", newName: "Event Manager" },
  "warehouseops@demo.com": { oldName: "Demo Warehouse Operations Manager", newName: "Warehouse Operations Manager" },
  "crew@demo.com": { oldName: "Demo Ground Crew", newName: "Ground Crew" },
  "crew1@demo.com": { oldName: "Demo Ground Crew 1", newName: "Ground Crew 1" },
  "crew2@demo.com": { oldName: "Demo Ground Crew 2", newName: "Ground Crew 2" },
  "crew3@demo.com": { oldName: "Demo Ground Crew 3", newName: "Ground Crew 3" },
  "crew4@demo.com": { oldName: "Demo Ground Crew 4", newName: "Ground Crew 4" },
  "crew5@demo.com": { oldName: "Demo Ground Crew 5", newName: "Ground Crew 5" },
  "crew6@demo.com": { oldName: "Demo Ground Crew 6", newName: "Ground Crew 6" },
  "crew7@demo.com": { oldName: "Demo Ground Crew 7", newName: "Ground Crew 7" },
}

function migrateBuiltinDisplayName(email: string | undefined, currentName: string | undefined): string | undefined {
  if (!email || !currentName) return currentName
  const mapping = BUILTIN_DEFAULT_NAME_RENAME_BY_EMAIL[email.trim().toLowerCase()]
  if (!mapping) return currentName
  return currentName.trim() === mapping.oldName ? mapping.newName : currentName
}

const SAMPLE_EVENT_CREW_MIGRATIONS: Record<
  string,
  {
    jobId: string
    oldProdEmails: string[]
    newProdLead: string
    oldOnsiteEmails: string[]
    newOnsiteEmails: string[]
    newOnsiteLead: string
    onsiteStart: string
    onsiteEnd: string
    rosterEmails: string[]
  }
> = {
  "evt-angelo-22": {
    jobId: "fab-angelo-22",
    oldProdEmails: ["crew4@demo.com", "crew1@demo.com", "crew3@demo.com"],
    newProdLead: "crew4@demo.com",
    oldOnsiteEmails: ["crew5@demo.com", "crew2@demo.com", "crew4@demo.com"],
    newOnsiteEmails: ["crew5@demo.com", "crew2@demo.com", "crew4@demo.com", "crew1@demo.com"],
    newOnsiteLead: "crew5@demo.com",
    onsiteStart: "2026-12-18T14:00",
    onsiteEnd: "2026-12-18T23:59",
    rosterEmails: ["crew1@demo.com", "crew2@demo.com", "crew4@demo.com", "crew5@demo.com"],
  },
  "evt-silky-23": {
    jobId: "fab-silky-23",
    oldProdEmails: ["crew6@demo.com", "crew7@demo.com"],
    newProdLead: "crew6@demo.com",
    oldOnsiteEmails: ["crew6@demo.com", "crew3@demo.com"],
    newOnsiteEmails: ["crew6@demo.com", "crew3@demo.com", "crew1@demo.com", "crew5@demo.com"],
    newOnsiteLead: "crew6@demo.com",
    onsiteStart: "2027-02-11T13:00",
    onsiteEnd: "2027-02-11T23:00",
    rosterEmails: ["crew1@demo.com", "crew3@demo.com", "crew5@demo.com", "crew6@demo.com"],
  },
  "evt-shunrenn-22": {
    jobId: "fab-shunrenn-22",
    oldProdEmails: ["crew4@demo.com", "crew7@demo.com"],
    newProdLead: "crew4@demo.com",
    oldOnsiteEmails: ["crew7@demo.com", "crew2@demo.com"],
    newOnsiteEmails: ["crew7@demo.com", "crew2@demo.com", "crew1@demo.com", "crew3@demo.com"],
    newOnsiteLead: "crew7@demo.com",
    onsiteStart: "2027-02-13T13:00",
    onsiteEnd: "2027-02-13T23:30",
    rosterEmails: ["crew1@demo.com", "crew2@demo.com", "crew3@demo.com", "crew4@demo.com", "crew7@demo.com"],
  },
  "evt-alexia-23": {
    jobId: "fab-alexia-23",
    oldProdEmails: ["crew6@demo.com", "crew1@demo.com", "crew3@demo.com"],
    newProdLead: "crew6@demo.com",
    oldOnsiteEmails: ["crew5@demo.com", "crew4@demo.com"],
    newOnsiteEmails: ["crew5@demo.com", "crew4@demo.com", "crew1@demo.com", "crew2@demo.com", "crew3@demo.com"],
    newOnsiteLead: "crew5@demo.com",
    onsiteStart: "2027-10-27T14:00",
    onsiteEnd: "2027-10-27T23:59",
    rosterEmails: ["crew1@demo.com", "crew2@demo.com", "crew3@demo.com", "crew4@demo.com", "crew5@demo.com", "crew6@demo.com"],
  },
}

const SAMPLE_CREW_DISPLAY_NAME: Record<string, string> = {
  "crew1@demo.com": "Ground Crew 1",
  "crew2@demo.com": "Ground Crew 2",
  "crew3@demo.com": "Ground Crew 3",
  "crew4@demo.com": "Ground Crew 4",
  "crew5@demo.com": "Ground Crew 5",
  "crew6@demo.com": "Ground Crew 6",
  "crew7@demo.com": "Ground Crew 7",
}

function sameEmailSet(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a.map((e) => e.trim().toLowerCase()).filter(Boolean))
  const setB = new Set(b.map((e) => e.trim().toLowerCase()).filter(Boolean))
  if (setA.size !== setB.size) return false
  for (const e of setA) if (!setB.has(e)) return false
  return true
}

function migrateSampleEventCrewsIfUnmodified(
  order: WarehouseOrderRequest,
  jobs: FabricationJob[],
): void {
  const spec = SAMPLE_EVENT_CREW_MIGRATIONS[order.eventId]
  if (!spec) return

  const currentOnsiteEmails = (order.eventSchedules ?? [])
    .filter((s) => s.status === "scheduled")
    .map((s) => s.crewEmail)
  const onsiteMatchesOldSeed =
    sameEmailSet(currentOnsiteEmails, spec.oldOnsiteEmails) &&
    (order.teamLeadEmail ?? "").trim().toLowerCase() === spec.newOnsiteLead

  if (onsiteMatchesOldSeed) {
    const schedule = validateAndComputeShiftSchedule({
      startDateTime: spec.onsiteStart,
      endDateTime: spec.onsiteEnd,
    })
    const breakMinutes = schedule.ok ? schedule.breakMinutes : 60
    const plannedProductiveHours = schedule.ok ? schedule.plannedProductiveHours : 8
    const dailyProductiveHoursByManilaDate = schedule.ok
      ? schedule.dailyProductiveHoursByManilaDate
      : { [spec.onsiteStart.slice(0, 10)]: plannedProductiveHours }

    const roster = (order.eventRoster ??= [])
    for (const email of spec.rosterEmails) {
      if (!roster.some((r) => r.crewEmail.trim().toLowerCase() === email)) {
        roster.push({
          crewEmail: email,
          crewName: SAMPLE_CREW_DISPLAY_NAME[email] ?? email,
          addedAt: order.approvedAt,
          addedByEmail: "warehouseops@demo.com",
          needsWarehouseReview: false,
        })
      }
    }

    const asgs = (order.eventAssignments ??= [])
    const scheds = (order.eventSchedules ??= [])
    for (const email of spec.newOnsiteEmails) {
      const crewName = SAMPLE_CREW_DISPLAY_NAME[email] ?? email
      const asgId = `evasg-${order.eventId}-${email.split("@")[0]}`
      if (!asgs.some((a) => a.crewEmail.trim().toLowerCase() === email)) {
        asgs.push({
          id: asgId,
          eventId: order.eventId,
          kind: "event-ops",
          phase: "event",
          activityType: "event",
          crewEmail: email,
          crewName,
          role: email === spec.newOnsiteLead ? "working-lead" : "crew",
          instructions:
            email === spec.newOnsiteLead
              ? "Onsite Event Lead: coordinate venue arrival, asset handoff, and post-event pull-out."
              : "Onsite Crew: assist with dispatch loading, setup, and strike.",
          status: "Assigned",
          updatedAt: order.approvedAt,
        })
      }
      if (!scheds.some((s) => s.status === "scheduled" && s.crewEmail.trim().toLowerCase() === email)) {
        scheds.push({
          id: `evsch-${order.eventId}-${email.split("@")[0]}`,
          eventId: order.eventId,
          assignmentId: asgId,
          crewEmail: email,
          crewName,
          startDateTime: spec.onsiteStart,
          endDateTime: spec.onsiteEnd,
          breakMinutes,
          plannedProductiveHours,
          dailyProductiveHoursByManilaDate,
          activityType: "event",
          status: "scheduled",
        })
      }
    }
    if (order.dispatchBatches?.length) {
      const batch = order.dispatchBatches[0]
      if (batch && Array.isArray(batch.assignedCrewEmails) && sameEmailSet(batch.assignedCrewEmails, spec.oldOnsiteEmails)) {
        batch.assignedCrewEmails = [...spec.newOnsiteEmails]
      }
    }
  }

  const fabJob = jobs.find((j) => j.id === spec.jobId)
  if (fabJob) {
    const currentProdEmails = fabJob.participantEmails?.length
      ? fabJob.participantEmails
      : fabJob.assignedCrewEmails
    const prodMatchesOldSeed =
      sameEmailSet(currentProdEmails, spec.oldProdEmails) &&
      (fabJob.productionLeadEmail ?? fabJob.inheritedLeadEmail ?? "").trim().toLowerCase() === spec.newProdLead
    if (prodMatchesOldSeed) {
      fabJob.participantEmails = [spec.newProdLead]
      fabJob.assignedCrewEmails = [spec.newProdLead]
      fabJob.assignments = (fabJob.assignments ?? []).filter(
        (a) => a.crewEmail.trim().toLowerCase() === spec.newProdLead,
      )
      fabJob.schedules = (fabJob.schedules ?? []).filter(
        (s) => s.crewEmail.trim().toLowerCase() === spec.newProdLead,
      )
      if (fabJob.id === "fab-angelo-22" && Array.isArray(fabJob.contributions)) {
        fabJob.contributions = fabJob.contributions.filter(
          (c) =>
            !c.id.startsWith("wcl-seed-fab-angelo-22-") ||
            c.crewEmail.trim().toLowerCase() === spec.newProdLead,
        )
      }
    }
  }
}

function backfillAngeloOnsiteAttendance(order: WarehouseOrderRequest): void {
  const targetDate = "2026-12-18"
  const submittedAt = "2026-12-18T06:15:00.000Z"
  const leadEmail = (order.teamLeadEmail ?? "crew5@demo.com").trim().toLowerCase()
  const leadName = order.teamLeadName?.trim() || "Ground Crew 5"
  const existing = (order.eventContributions ??= [])
  const schedules = (order.eventSchedules ?? []).filter(
    (s) =>
      s.status === "scheduled" &&
      Boolean(s.dailyProductiveHoursByManilaDate?.[targetDate]),
  )
  for (const sched of schedules) {
    const cleanEmail = sched.crewEmail.trim().toLowerCase()
    if (!cleanEmail) continue
    const alreadyExists = existing.some(
      (c) =>
        c.crewEmail.trim().toLowerCase() === cleanEmail &&
        c.manilaDate === targetDate,
    )
    if (alreadyExists) continue
    const matchedAssignment = (order.eventAssignments ?? []).find(
      (a) => a.crewEmail.trim().toLowerCase() === cleanEmail,
    )
    const hours =
      sched.dailyProductiveHoursByManilaDate?.[targetDate] ??
      sched.plannedProductiveHours ??
      8
    existing.push({
      id: `wcl-seed-evt-angelo-22-${cleanEmail.split("@")[0]}-${targetDate}`,
      assignmentId:
        sched.assignmentId ??
        matchedAssignment?.id ??
        `lead-onsite-${order.eventId}`,
      eventId: order.eventId,
      crewEmail: cleanEmail,
      crewName: sched.crewName || matchedAssignment?.crewName || cleanEmail,
      manilaDate: targetDate,
      attendance: "Present",
      actualProductiveHours: hours,
      contributionSummary: `Onsite attendance marked Present by ${leadName} on ${targetDate}.`,
      photoUrls: [],
      submittedByEmail: leadEmail,
      submittedByName: leadName,
      submittedAt,
      updatedAt: submittedAt,
      status: "Submitted",
      decisionHistory: [
        {
          action: "Submitted",
          actorEmail: leadEmail,
          actorName: leadName,
          at: submittedAt,
          note: "Onsite roster attendance (Present)",
        },
      ],
    })
  }
}

function backfillAngeloProductionAttendance(
  job: FabricationJob,
  currentContributions: WorkerContributionLog[],
): WorkerContributionLog[] {
  const targetDate = "2026-12-15"
  const submittedAt = "2026-12-15T01:15:00.000Z"
  const leadEmail = (
    job.productionLeadEmail ??
    job.inheritedLeadEmail ??
    "crew4@demo.com"
  )
    .trim()
    .toLowerCase()
  const leadName =
    job.productionLeadName?.trim() ||
    job.inheritedLeadName?.trim() ||
    "Ground Crew 4"
  const next = [...currentContributions]
  const schedules = (job.schedules ?? []).filter(
    (s) =>
      s.status === "scheduled" &&
      Boolean(s.dailyProductiveHoursByManilaDate?.[targetDate]),
  )
  for (const sched of schedules) {
    const cleanEmail = sched.crewEmail.trim().toLowerCase()
    if (!cleanEmail) continue
    const alreadyExists = next.some(
      (c) =>
        c.crewEmail.trim().toLowerCase() === cleanEmail &&
        c.manilaDate === targetDate,
    )
    if (alreadyExists) continue
    const matchedAssignment = (job.assignments ?? []).find(
      (a) => a.crewEmail.trim().toLowerCase() === cleanEmail,
    )
    const hours =
      sched.dailyProductiveHoursByManilaDate?.[targetDate] ??
      sched.plannedProductiveHours ??
      7
    next.push({
      id: `wcl-seed-fab-angelo-22-${cleanEmail.split("@")[0]}-${targetDate}`,
      assignmentId:
        sched.assignmentId ??
        matchedAssignment?.id ??
        `lead-job-${job.id}`,
      eventId: job.eventId,
      jobId: job.id,
      crewEmail: cleanEmail,
      crewName: sched.crewName || matchedAssignment?.crewName || cleanEmail,
      manilaDate: targetDate,
      attendance: "Present",
      actualProductiveHours: hours,
      contributionSummary: `Production attendance marked Present by ${leadName} on ${targetDate}.`,
      photoUrls: [],
      submittedByEmail: leadEmail,
      submittedByName: leadName,
      submittedAt,
      updatedAt: submittedAt,
      status: "Submitted",
      decisionHistory: [
        {
          action: "Submitted",
          actorEmail: leadEmail,
          actorName: leadName,
          at: submittedAt,
          note: "Production roster attendance (Present)",
        },
      ],
    })
  }
  return next
}

export function migrateOperationsStore(
  rawState: OperationsStoreState,
): OperationsStoreState {
  const now = rawState.migratedAt || "2026-04-13T18:00:00.000Z"
  const state: OperationsStoreState = {
    ...rawState,
    version: Math.max(3, rawState.version || 1),
    migratedAt: now,
    vendors: Array.isArray(rawState.vendors)
      ? rawState.vendors.map((v) => ({
        ...v,
        ...(SEED_RENTAL_VENDOR_IDS.has(v.id)
          ? { vendorType: "Rental Asset" as const }
          : {}),
        status:
          v.status === "On Hold" || v.status === "Inactive"
            ? v.status
            : "Active",
      }))
      : buildSeedVendors(),
    cancelledEvents: Array.isArray(rawState.cancelledEvents)
      ? rawState.cancelledEvents
      : [],
    leaveLetters: Array.isArray(rawState.leaveLetters)
      ? rawState.leaveLetters
        .filter(
          (letter) =>
            !(letter.id === "leave-live-1" && letter.crewEmail === "crew2@demo.com") &&
            !(letter.id === "leave-live-2" && letter.crewEmail === "crew3@demo.com"),
        )
        .map((letter) => ({
          ...letter,
          crewName: migrateBuiltinDisplayName(letter.crewEmail, letter.crewName) ?? letter.crewName,
        }))
      : [],
    crewNotificationDeliveries: Array.isArray(rawState.crewNotificationDeliveries)
      ? rawState.crewNotificationDeliveries
      : undefined,
    customInventoryCategories: Array.isArray(rawState.customInventoryCategories)
      ? rawState.customInventoryCategories.filter(
        (c): c is string => typeof c === "string" && c.trim().length > 0,
      )
      : [],
    deletedInventoryCategories: Array.isArray(rawState.deletedInventoryCategories)
      ? rawState.deletedInventoryCategories.filter(
        (c): c is string => typeof c === "string" && c.trim().length > 0,
      )
      : [],
    inventory: Array.isArray(rawState.inventory) ? rawState.inventory : [],
    orderRequests: Array.isArray(rawState.orderRequests)
      ? rawState.orderRequests
      : [],
    fabricationJobs: Array.isArray(rawState.fabricationJobs)
      ? rawState.fabricationJobs
      : [],
    afterShiftPhotos: Array.isArray(rawState.afterShiftPhotos)
      ? rawState.afterShiftPhotos
      : [],
    incidentReports: Array.isArray(rawState.incidentReports)
      ? rawState.incidentReports
      : [],
    deficitQueue: Array.isArray(rawState.deficitQueue)
      ? rawState.deficitQueue
      : [],
    acquisitions: Array.isArray(rawState.acquisitions)
      ? rawState.acquisitions
      : [],
  }

  // Mark imported fabrication shift photos as legacy evidence if not already marked
  const legacyPhotoJobIds = new Set<string>(
    state.fabricationJobs
      .filter((j) => !j.submissions || j.submissions.length === 0)
      .map((j) => j.id),
  )

  state.afterShiftPhotos = state.afterShiftPhotos.map((photo) => {
    if (
      photo.isFabricationWork &&
      photo.fabricationJobId &&
      legacyPhotoJobIds.has(photo.fabricationJobId) &&
      photo.isLegacyImportedEvidence === undefined
    ) {
      return { ...photo, isLegacyImportedEvidence: true }
    }
    return photo
  })

  // Migrate Order Requests (roster, lead flags, free-text schedules)
  state.orderRequests = state.orderRequests.map((order) => {
    let flags = Array.isArray(order.migrationReviewFlags)
      ? [...order.migrationReviewFlags]
      : []
    const resolutionHistory = Array.isArray(order.migrationResolutionHistory)
      ? [...order.migrationResolutionHistory]
      : []
    const roster: EventRosterMember[] = (
      Array.isArray(order.eventRoster) ? order.eventRoster : []
    ).map((r) => ({
      ...r,
      crewName: migrateBuiltinDisplayName(r.crewEmail, r.crewName) ?? r.crewName,
    }))

    // Seed roster from existing crewAssignments + teamLeadEmail without duplicating
    const upsertRoster = (
      email: string,
      name: string,
      needsReview: boolean,
    ) => {
      const cleanEmail = email.trim().toLowerCase()
      if (!cleanEmail) return
      if (!roster.some((r) => r.crewEmail.toLowerCase() === cleanEmail)) {
        roster.push({
          crewEmail: cleanEmail,
          crewName: name.trim() || cleanEmail,
          addedAt: order.approvedAt || now,
          addedByEmail: order.approvedByEmail || "system-migration",
          needsWarehouseReview: needsReview,
        })
      }
    }

    for (const asg of order.crewAssignments ?? []) {
      const isDemo = asg.crewEmail.trim().toLowerCase() === "crew@demo.com"
      upsertRoster(asg.crewEmail, asg.crewName, isDemo)
      if (isDemo) {
        flags = ensureFlag(
          flags,
          {
            code: "DEMO_ACCOUNT_ASSIGNED",
            targetType: "assignment",
            targetId: asg.id,
            message: `Assignment ${asg.id} uses demo account crew@demo.com and requires Warehouse review.`,
            blockingActions: [],
          },
          now,
        )
      }
    }

    if (order.teamLeadEmail) {
      const isDemoLead =
        order.teamLeadEmail.trim().toLowerCase() === "crew@demo.com"
      upsertRoster(
        order.teamLeadEmail,
        order.teamLeadName || order.teamLeadEmail,
        isDemoLead,
      )
      const latestLeadEntry = order.teamLeadHistory?.[0]
      const wasAutoLead =
        !order.teamLeadExplicitlySelected &&
        (latestLeadEntry?.reason === "Initial Team Lead designation." ||
          latestLeadEntry?.isAutoDesignatedLegacy ||
          isDemoLead)

      if (wasAutoLead) {
        flags = ensureFlag(
          flags,
          {
            code: "AUTO_DESIGNATED_TEAM_LEAD",
            targetType: "lead",
            targetId: order.eventId,
            message: `Team Lead (${order.teamLeadEmail}) was automatically designated or uses a demo account; Warehouse must confirm or replace the Event Team Lead.`,
            blockingActions: [],
          },
          now,
        )
      }
    }

    const updatedCrewAssignments = (order.crewAssignments ?? []).map((asg) => {
      const rawSched = asg.legacyScheduleText ?? asg.schedule ?? ""
      const parsed = tryParseStrictLegacySchedule(rawSched)
      if (!parsed && rawSched.trim()) {
        flags = ensureFlag(
          flags,
          {
            code: "UNPARSEABLE_SCHEDULE_TEXT",
            targetType: "schedule",
            targetId: asg.id,
            message: `Schedule "${rawSched}" on assignment ${asg.id} (${asg.crewName}) is free-text and requires explicit Asia/Manila start and end dates/times.`,
            blockingActions: [],
          },
          now,
        )
        return {
          ...asg,
          crewName: migrateBuiltinDisplayName(asg.crewEmail, asg.crewName) ?? asg.crewName,
          legacyScheduleText: rawSched,
          needsWarehouseReview: hasUnresolvedMigrationFlag(
            flags,
            "UNPARSEABLE_SCHEDULE_TEXT",
          ),
        }
      }
      const migratedCrewName = migrateBuiltinDisplayName(asg.crewEmail, asg.crewName)
      return migratedCrewName !== asg.crewName ? { ...asg, crewName: migratedCrewName ?? asg.crewName } : asg
    })

    const hasReturnPhaseRecord = Boolean(
      order.warehouseClosed || order.returnChecklist || order.warehouseArrival,
    )
    const updatedStockLines = (order.stockLines ?? []).map((line) => {
      // A truck arrival is evidence of arrival, not a verified count of zero.
      // Preserve genuine historical totals and any previously submitted verification.
      if (line.returnCounted === true) return line
      if (!order.warehouseClosed && !order.returnChecklist &&
          line.legacyEventReturnedQty === undefined &&
          (order.dispatchBatches ?? []).some(batch =>
            !batch.deletedAt && batch.stage !== "Cancelled" && batch.stage !== "Returned" &&
            batch.items.some(item => item.assetId === line.assetId || item.manifestLineId === line.assetId ||
              item.manifestLineId === `stk-${line.assetId}` || item.manifestLineId === `fab-${line.assetId}`)
          )) {
        return line.legacyReturnUncertain && line.returnedQty === 0 && !order.returnChecklistHistory?.length
          ? { ...line, legacyReturnUncertain: false }
          : line
      }
      if (hasReturnPhaseRecord) {
        if (line.loadedQty > 0 && line.returnedQty === 0) {
          return {
            ...line,
            returnCounted: false,
            legacyReturnUncertain: true,
          }
        }
        if (line.returnedQty > 0) {
          return {
            ...line,
            returnCounted: true,
            legacyReturnUncertain: false,
          }
        }
      }
      return line
    })

    const migratedOrder: WarehouseOrderRequest = {
      ...order,
      ...(order.teamLeadName
        ? { teamLeadName: migrateBuiltinDisplayName(order.teamLeadEmail, order.teamLeadName) }
        : {}),
      ...(!isVenueLocation(order.venueLocation) && SEED_EVENT_VENUE_LOCATIONS[order.eventId]
        ? { venueLocation: SEED_EVENT_VENUE_LOCATIONS[order.eventId] }
        : {}),
      stockLines: updatedStockLines,
      eventRoster: roster,
      eventAssignments: Array.isArray(order.eventAssignments)
        ? order.eventAssignments.map((asg) => ({
          ...asg,
          crewName: migrateBuiltinDisplayName(asg.crewEmail, asg.crewName) ?? asg.crewName,
        }))
        : [],
      eventSchedules: Array.isArray(order.eventSchedules)
        ? order.eventSchedules.map((sched) => ({
          ...sched,
          crewName: migrateBuiltinDisplayName(sched.crewEmail, sched.crewName) ?? sched.crewName,
        }))
        : [],
      eventContributions: Array.isArray(order.eventContributions)
        ? order.eventContributions
        : [],
      loadingChecklistHistory: Array.isArray(order.loadingChecklistHistory)
        ? order.loadingChecklistHistory
        : [],
      returnChecklistHistory: Array.isArray(order.returnChecklistHistory)
        ? order.returnChecklistHistory
        : [],
      crewAssignments: updatedCrewAssignments,
      migrationReviewFlags: flags,
      migrationResolutionHistory: resolutionHistory,
      ...(order.projectId ? { projectId: order.projectId } : {}),
      ...(order.moodBoardId
        ? { moodBoardId: order.moodBoardId }
        : order.projectId
          ? { moodBoardId: `pitch:${order.projectId}` }
          : {}),
    }
    if (migratedOrder.eventId === "evt-angelo-22") {
      backfillAngeloOnsiteAttendance(migratedOrder)
    }
    migrateSampleEventCrewsIfUnmodified(migratedOrder, state.fabricationJobs)
    if (migratedOrder.eventId === "evt-angelo-22") {
      backfillAngeloOnsiteAttendance(migratedOrder)
    }
    autoReleaseApprovedOrderManifest(
      state,
      migratedOrder,
      "Auto-released on approval",
      now,
    )
    return migratedOrder
  })

  // Migrate Fabrication Jobs non-destructively
  state.fabricationJobs = state.fabricationJobs.map((job) => {
    const order = state.orderRequests.find((o) => o.eventId === job.eventId)
    let flags = Array.isArray(job.migrationReviewFlags)
      ? [...job.migrationReviewFlags]
      : []
    const resolutionHistory = Array.isArray(job.migrationResolutionHistory)
      ? [...job.migrationResolutionHistory]
      : []
    const submissions = Array.isArray(job.submissions)
      ? [...job.submissions]
      : []
    const correctionRequests = Array.isArray(job.correctionRequests)
      ? [...job.correctionRequests]
      : []
    const schedules = (Array.isArray(job.schedules) ? job.schedules : []).map((s) => ({
      ...s,
      crewName: migrateBuiltinDisplayName(s.crewEmail, s.crewName) ?? s.crewName,
    }))
    const assignments = (Array.isArray(job.assignments) ? job.assignments : []).map((a) => ({
      ...a,
      crewName: migrateBuiltinDisplayName(a.crewEmail, a.crewName) ?? a.crewName,
    }))
    const contributions = Array.isArray(job.contributions)
      ? [...job.contributions]
      : []
    const groupProgressReports = Array.isArray(job.groupProgressReports)
      ? [...job.groupProgressReports]
      : []

    let status = job.status
    if (status === "Pending") {
      status = "Unassigned"
    } else if (status === "Needs Correction") {
      status = "In Production"
      if (correctionRequests.length === 0 && job.correctionNotes) {
        correctionRequests.push({
          id: `cor-mig-${job.id}`,
          jobId: job.id,
          eventId: job.eventId,
          round: 1,
          requestedByEmail: "warehouseops@demo.com",
          requestedByName: "Warehouse Operations Manager",
          requestedAt: job.updatedAt || now,
          explanation: job.correctionNotes,
          referencePhotoUrls: [],
          responsibleCrewEmails: [],
          createdAssignmentIds: [],
          scheduledAdditionalShiftIds: [],
        })
      }
      flags = ensureFlag(
        flags,
        {
          code: "MIGRATED_CORRECTION_NEEDS_ASSIGNMENT",
          targetType: "job",
          targetId: job.id,
          message:
            "Migrated correction request requires Warehouse to confirm responsible workers and schedules.",
          blockingActions: ["submit", "approve"],
        },
        now,
      )
    }

    // Do NOT downgrade ongoing In Production jobs to Unassigned; flag missing schedules/participants instead
    const hasConfirmedParticipants =
      Array.isArray(job.participantEmails) && job.participantEmails.length > 0
    const hasConfirmedSchedules =
      schedules.some((s) => s.status === "scheduled" && !s.needsWarehouseReview)

    const hasDemoEmail = (job.assignedCrewEmails ?? []).some(
      (e) => e.trim().toLowerCase() === "crew@demo.com",
    )
    if (hasDemoEmail && !hasConfirmedParticipants) {
      flags = ensureFlag(
        flags,
        {
          code: "DEMO_ACCOUNT_ASSIGNED",
          targetType: "job",
          targetId: job.id,
          message: `Job ${job.spec.name} references demo account crew@demo.com; Warehouse must confirm actual participants.`,
          blockingActions: ["submit", "approve"],
        },
        now,
      )
    }

    if (status === "In Production") {
      if (!hasConfirmedParticipants && (job.assignedCrewEmails ?? []).length > 0) {
        flags = ensureFlag(
          flags,
          {
            code: "UNCONFIRMED_PARTICIPANTS",
            targetType: "job",
            targetId: job.id,
            message:
              "Crew emails do not establish confirmed assignments; Warehouse must confirm participants.",
            blockingActions: ["submit", "approve"],
          },
          now,
        )
      }
      if (!hasConfirmedSchedules) {
        flags = ensureFlag(
          flags,
          {
            code: "MISSING_CONFIRMED_SCHEDULE",
            targetType: "job",
            targetId: job.id,
            message:
              "Ongoing In Production job is missing structured Asia/Manila shift schedules; enter schedules or update status.",
            blockingActions: ["submit", "approve"],
          },
          now,
        )
      }
    }

    // For Awaiting Verification jobs with imported photos and no explicit VerificationSubmission:
    // Label imported photos as legacy evidence; never fabricate a submission, submitter, or timestamp.
    if (status === "Awaiting Verification" && submissions.length === 0) {
      flags = ensureFlag(
        flags,
        {
          code: "LEGACY_EVIDENCE_NO_EXPLICIT_SUBMISSION",
          targetType: "job",
          targetId: job.id,
          message:
            "Job is Awaiting Verification with imported shift photos but no explicit finished-work submission.",
          blockingActions: ["approve"],
        },
        now,
      )
    }

    // For Ready to Load jobs missing reviewer/evidence or full quantity:
    if (status === "Ready to Load") {
      const missingEvidence =
        !job.verifiedByEmail ||
        !job.verifiedPhotoUrl ||
        job.completedQty < job.spec.requestedQty ||
        (!job.approval && submissions.length === 0)
      if (missingEvidence && !job.approval?.isHistoricalException) {
        flags = ensureFlag(
          flags,
          {
            code: "LEGACY_APPROVAL_MISSING_EVIDENCE",
            targetType: "job",
            targetId: job.id,
            message:
              "Ready to Load job is missing complete verification evidence or explicit submission record; Warehouse verification is required before loading sign-off.",
            blockingActions: ["loading-signoff"],
          },
          now,
        )
      }
    }

    const resolvedMode = job.assignmentMode ?? "group"
    const participantsForLeadRule =
      Array.isArray(job.participantEmails) && job.participantEmails.length > 0
        ? job.participantEmails
        : (job.assignedCrewEmails ?? [])
    const isSingleWorkerIndividual =
      resolvedMode === "individual" && participantsForLeadRule.length <= 1
    const allowInheritedLead = !isSingleWorkerIndividual

    const inheritedLeadEmail = allowInheritedLead
      ? (job.inheritedLeadEmail ?? order?.teamLeadEmail ?? undefined)
      : job.inheritedLeadEmail
    const inheritedLeadName = migrateBuiltinDisplayName(
      inheritedLeadEmail,
      allowInheritedLead
        ? (job.inheritedLeadName ?? order?.teamLeadName ?? undefined)
        : job.inheritedLeadName,
    )
    const productionLeadEmail = allowInheritedLead
      ? (job.productionLeadEmail ?? inheritedLeadEmail)
      : job.productionLeadEmail
    const productionLeadName = migrateBuiltinDisplayName(
      productionLeadEmail,
      allowInheritedLead
        ? (job.productionLeadName ?? inheritedLeadName)
        : job.productionLeadName,
    )

    return {
      ...job,
      ...(job.id === "fab-angelo-22"
        ? {
          contributions: backfillAngeloProductionAttendance(
            job,
            contributions,
          ),
        }
        : { contributions }),
      status,
      assignmentMode: resolvedMode,
      inheritedLeadEmail,
      inheritedLeadName,
      productionLeadEmail,
      productionLeadName,
      estimateBasis:
        job.estimateBasis ?? job.spec.estimateBasis ?? "per-unit",
      estimatedHoursPerUnitOrSet:
        job.estimatedHoursPerUnitOrSet ?? job.spec.estimatedHoursPerUnitOrSet,
      participantEmails: job.participantEmails ?? [],
      assignments,
      schedules,
      groupProgressReports,
      submissions,
      correctionRequests,
      migrationReviewFlags: flags,
      migrationResolutionHistory: resolutionHistory,
      needsWarehouseReview: hasUnresolvedMigrationFlag(flags),
    }
  })

  // Migrate Incident Reports non-destructively (never fabricate missing inventoryAdjustedQty or guess provenance)
  state.incidentReports = (Array.isArray(state.incidentReports) ? state.incidentReports : []).map(
    (rep) => {
      const withProvenance = rep.reportSource
        ? rep
        : { ...rep, reportSource: "legacy-unknown" as const }
      if (
        withProvenance.legacyInventoryReconciliation &&
        !withProvenance.needsWarehouseInventoryReconciliation
      ) {
        return withProvenance
      }
      if (typeof withProvenance.inventoryAdjustedQty === "number") {
        return withProvenance
      }
      if (withProvenance.legacyInventoryAttribution) {
        return withProvenance
      }
      return {
        ...withProvenance,
        legacyInventoryAttribution: "uncertain" as const,
      }
    },
  )

  if (state.orderRequests.some((o) => o.isPreviewSeed)) {
    state.deficitQueue = state.deficitQueue.filter(
      (d) => d.id !== "def-demo-stock-request-0001",
    )
    state.incidentReports = state.incidentReports.filter(
      (r) => r.id !== "inc-demo-coral-orchid-0004",
    )
    state.acquisitions = state.acquisitions.filter(
      (a) =>
        a.id !== "acq-demo-coral-orchid-0004" &&
        a.id !== "acq-demo-pale-blue-0002",
    )
  }

  if (state.inventory && state.inventory.length > 0) {
    state.inventory = state.inventory.map((item) => ({
      ...item,
      recordGeneration: item.recordGeneration ?? `invgen-legacy-${item.assetId}`,
    }))
  }

  let maxAssetSeq = Math.max(23, rawState.nextInventoryAssetSeq ?? 0)
  const scanAssetSeq = (assetId?: string | null) => {
    if (!assetId) return
    const m = String(assetId).match(/(\d+)$/)
    if (m) {
      const n = Number(m[1])
      if (Number.isFinite(n) && n > maxAssetSeq) maxAssetSeq = n
    }
  }
  for (const item of state.inventory) scanAssetSeq(item.assetId)
  for (const adj of state.stockAdjustments ?? []) scanAssetSeq(adj.assetId)
  for (const def of state.deficitQueue) scanAssetSeq(def.assetId)
  for (const acq of state.acquisitions) scanAssetSeq(acq.assetId)
  for (const ord of state.orderRequests) {
    for (const line of ord.stockLines ?? []) scanAssetSeq(line.assetId)
  }
  state.nextInventoryAssetSeq = maxAssetSeq

  return backfillOperationsAccountIds(state).state
}

function buildInitialOperationsStore(): OperationsStoreState {
  const inventory = buildSeedInventory()
  const findCatalog = (id: string) => catalogAssets.find((a) => a.id === id)
  const makeStockLine = (assetId: string, fallbackName: string, qty: number): StockAllocationLine => {
    const asset = findCatalog(assetId)
    const index = catalogAssets.findIndex((a) => a.id === assetId)
    return {
      assetId,
      assetCode: `AST-${String((index >= 0 ? index : 0) + 1).padStart(4, "0")}`,
      name: asset?.name ?? fallbackName,
      category: asset?.category ?? "Decor",
      image: asset?.image ?? `/event-manager-images/cutouts/${assetId}.webp`,
      unit: asset?.unit ?? "pieces",
      approvedRequestedQty: qty,
      allocatedQty: qty,
      deficitQty: 0,
      releasedForLoadQty: 0,
      loadedQty: 0,
      loadingVerified: false,
      returnedQty: 0,
    }
  }

  const crewNames: Record<string, string> = {
    "crew1@demo.com": "Ground Crew 1",
    "crew2@demo.com": "Ground Crew 2",
    "crew3@demo.com": "Ground Crew 3",
    "crew4@demo.com": "Ground Crew 4",
    "crew5@demo.com": "Ground Crew 5",
    "crew6@demo.com": "Ground Crew 6",
    "crew7@demo.com": "Ground Crew 7",
  }

  const makeRoster = (eventId: string, emails: string[], addedAt: string): EventRosterMember[] =>
    emails.map((email) => ({
      id: `ros-${eventId}-${email.split("@")[0]}`,
      eventId,
      crewEmail: email,
      crewName: crewNames[email] ?? email,
      addedAt,
      addedByEmail: "warehouseops@demo.com",
      needsWarehouseReview: false,
    }))

  const makeOnsiteDutiesAndSchedules = (
    eventId: string,
    leadEmail: string,
    crewEmails: string[],
    startDateTime: string,
    endDateTime: string,
  ) => {
    const schedule = validateAndComputeShiftSchedule({ startDateTime, endDateTime })
    const breakMinutes = schedule.ok ? schedule.breakMinutes : 60
    const plannedProductiveHours = schedule.ok ? schedule.plannedProductiveHours : 8
    const dailyProductiveHoursByManilaDate = schedule.ok
      ? schedule.dailyProductiveHoursByManilaDate
      : { [startDateTime.slice(0, 10)]: plannedProductiveHours }

    const eventAssignments = crewEmails.map((email) => ({
      id: `evasg-${eventId}-${email.split("@")[0]}`,
      eventId,
      kind: "event-ops" as const,
      phase: "event" as const,
      activityType: "event" as const,
      crewEmail: email,
      crewName: crewNames[email] ?? email,
      role: email === leadEmail ? ("working-lead" as const) : ("crew" as const),
      instructions:
        email === leadEmail
          ? "Onsite Event Lead: oversee dispatch loading verification, venue arrival check, supplier handoff, and post-event pull-out."
          : "Onsite Crew: assist with load-in, table/asset staging, and post-event strike.",
      status: "In Progress" as const,
      updatedAt: `${startDateTime}:00+08:00`,
    }))
    const eventSchedules = crewEmails.map((email) => ({
      id: `evsch-${eventId}-${email.split("@")[0]}`,
      eventId,
      assignmentId: `evasg-${eventId}-${email.split("@")[0]}`,
      crewEmail: email,
      crewName: crewNames[email] ?? email,
      startDateTime,
      endDateTime,
      breakMinutes,
      plannedProductiveHours,
      dailyProductiveHoursByManilaDate,
      activityType: "event" as const,
      status: "scheduled" as const,
    }))
    return { eventAssignments, eventSchedules }
  }

  const shiftManilaDate = (dateKey: string, deltaDays: number): string => {
    const [y, m, d] = dateKey.split("-").map(Number)
    const utc = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0))
    return utc.toISOString().slice(0, 10)
  }

  const makeFabJob = (params: {
    id: string
    eventId: string
    eventTitle: string
    eventDateKey: string
    spec: CustomFabricationSpec
    leadEmail: string
    crewEmails: string[]
    startDateTime: string
    endDateTime: string
    createdAt: string
  }): FabricationJob => {
    const prodDeadlineDate = shiftManilaDate(params.eventDateKey, -2)
    const prodStartDate = shiftManilaDate(prodDeadlineDate, -14)
    const schedule = validateAndComputeShiftSchedule({
      startDateTime: params.startDateTime,
      endDateTime: params.endDateTime,
    })
    const breakMinutes = schedule.ok ? schedule.breakMinutes : 60
    const plannedProductiveHours = schedule.ok ? schedule.plannedProductiveHours : 7
    const dailyProductiveHoursByManilaDate = schedule.ok
      ? schedule.dailyProductiveHoursByManilaDate
      : { [params.startDateTime.slice(0, 10)]: plannedProductiveHours }
    return {
      id: params.id,
      eventId: params.eventId,
      eventTitle: params.eventTitle,
      customItemId: params.spec.id,
      spec: params.spec,
      status: "In Production",
      productionWindow: {
        startDate: prodStartDate,
        deadlineDate: prodDeadlineDate,
        availableProductionDays: 15,
        confirmed: true,
        confirmedAt: params.createdAt,
        confirmedByEmail: "warehouseops@demo.com",
        confirmedByName: "Warehouse Operations Manager",
      },
      assignedCrewEmails: params.crewEmails,
      participantEmails: params.crewEmails,
      assignmentMode: "group",
      inheritedLeadEmail: params.leadEmail,
      inheritedLeadName: crewNames[params.leadEmail],
      productionLeadEmail: params.leadEmail,
      productionLeadName: crewNames[params.leadEmail],
      assignments: params.crewEmails.map((email) => ({
        id: `jasg-${params.id}-${email.split("@")[0]}`,
        eventId: params.eventId,
        kind: "production" as const,
        jobId: params.id,
        activityType: "fabrication" as const,
        crewEmail: email,
        crewName: crewNames[email] ?? email,
        role: email === params.leadEmail ? ("working-lead" as const) : ("crew" as const),
        instructions:
          email === params.leadEmail
            ? `Production Team Lead: coordinate ${params.spec.name} build, QC check, and Warehouse verification submission.`
            : `Production Crew: fabricate and finish ${params.spec.name} per build specs.`,
        status: "In Progress" as const,
        progressPercent: 45,
        updatedAt: params.createdAt,
      })),
      schedules: params.crewEmails.map((email) => ({
        id: `jsch-${params.id}-${email.split("@")[0]}`,
        eventId: params.eventId,
        jobId: params.id,
        assignmentId: `jasg-${params.id}-${email.split("@")[0]}`,
        crewEmail: email,
        crewName: crewNames[email] ?? email,
        startDateTime: params.startDateTime,
        endDateTime: params.endDateTime,
        breakMinutes,
        plannedProductiveHours,
        dailyProductiveHoursByManilaDate,
        activityType: "fabrication" as const,
        status: "scheduled" as const,
      })),
      progressPercent: 45,
      completedQty: 0,
      materialsVerified: true,
      linkedShiftPhotoIds: [],
      releasedForLoading: false,
      updatedAt: params.createdAt,
      submissions: [],
    }
  }

  // Event 1: 22nd Birthday Angelo Dondonayos (Dec 18, 2026)
  const specAngelo: CustomFabricationSpec = {
    id: "cust-angelo-backdrop",
    name: "Backlit 22 backdrop",
    requestedQty: 1,
    dimensions: "2.4m H × 3.2m W × 0.45m D",
    materials: "CNC-routed matte midnight-blue acrylic face, powder-coated steel truss frame, 24V warm-cool LED strip array",
    colors: "Midnight Blue (#102542) & Cool Silver Glow (#E2E8F0)",
    finish: "Satin anti-glare architectural paint with diffused acrylic edge halo",
    buildInstructions: "Recess 24V power supply in weighted rear plinth; test dimmer controller and stage-anchor ballast prior to dispatch.",
    referenceImages: ["/event-manager-images/newyear.jpg"],
    estimatedHoursPerUnitOrSet: 8,
    estimateBasis: "per-unit",
  }
  const angeloOnsite = makeOnsiteDutiesAndSchedules(
    "evt-angelo-22",
    "crew5@demo.com",
    ["crew5@demo.com", "crew2@demo.com", "crew4@demo.com", "crew1@demo.com"],
    "2026-12-18T14:00",
    "2026-12-18T23:59",
  )
  const angeloLead = { submittedByEmail: "crew5@demo.com", submittedByName: "Ground Crew 5" }
  const angeloWarehouse = { email: "warehouseops@demo.com", name: "Warehouse Operations Manager" }
  const angeloLoading: NonNullable<WarehouseOrderRequest["loadingChecklist"]> = {
    ...angeloLead,
    submittedAt: "2026-12-18T05:30:00.000Z",
    notes: "Verified 36 stock pieces and the finished backdrop before departure.",
  }
  const angeloDeparture: NonNullable<WarehouseOrderRequest["outboundDeparture"]> = {
    confirmedByEmail: angeloLead.submittedByEmail,
    confirmedByName: angeloLead.submittedByName,
    confirmedAt: "2026-12-18T06:00:00.000Z",
    vehiclePlate: "DEMO 0101",
    driverName: "Sample dispatch driver",
    notes: "Full manifest secured for transport to the venue.",
  }
  const angeloVenueArrival: NonNullable<WarehouseOrderRequest["venueArrival"]> = {
    ...angeloLead,
    checkpoint: "Venue Arrival",
    submittedAt: "2026-12-18T07:30:00.000Z",
    photoUrl: "/event-manager-images/samples/newyear-1.webp",
    notes: "All cargo received at the venue. Sample photo for demonstration.",
  }
  const angeloPullOut: NonNullable<WarehouseOrderRequest["postEventPullOut"]> = {
    confirmedByEmail: angeloLead.submittedByEmail,
    confirmedByName: angeloLead.submittedByName,
    confirmedAt: "2026-12-18T15:45:00.000Z",
    photoUrl: "/event-manager-images/samples/newyear-2.webp",
    notes: "Cargo checked and packed after the event. Sample photo for demonstration.",
  }
  const angeloWarehouseArrival: NonNullable<WarehouseOrderRequest["warehouseArrival"]> = {
    ...angeloLead,
    checkpoint: "Warehouse Arrival",
    submittedAt: "2026-12-18T17:00:00.000Z",
    photoUrl: "/event-manager-images/planning.jpg",
    notes: "Truck received at the warehouse. Sample photo for demonstration.",
  }
  const angeloStockLines = [
    makeStockLine("evtast-0016", "Clear glass vase", 12),
    makeStockLine("evtast-0019", "Crystal candle holder", 24),
    {
      ...makeStockLine(specAngelo.id, specAngelo.name, specAngelo.requestedQty),
      assetCode: "FAB-O-22",
      category: "Custom Fabrication",
      image: specAngelo.referenceImages[0],
      unit: "unit",
    },
  ].map((line): StockAllocationLine => ({
    ...line,
    releasedForLoadQty: line.approvedRequestedQty,
    loadedQty: line.approvedRequestedQty,
    dispatchedQty: line.approvedRequestedQty,
    loadingVerified: true,
    loadingCounted: true,
    returnedQty: line.approvedRequestedQty,
    returnCounted: true,
  }))
  const orderAngelo: WarehouseOrderRequest = {
    id: "ORD-2026-0101",
    eventId: "evt-angelo-22",
    projectId: "evt-angelo-22",
    moodBoardId: "pitch:evt-angelo-22",
    eventTitle: "22nd Birthday Angelo Dondonayos",
    clientName: "Angelo Dondonayos",
    clientEmail: "angelo.dondonayos@example.ph",
    venue: "Metro Manila function hall",
    venueLocation: SEED_EVENT_VENUE_LOCATIONS["evt-angelo-22"],
    startDateTime: "2026-12-18T18:00",
    endDateTime: "2026-12-18T23:30",
    theme: "Midnight Blue",
    pax: 100,
    approvalNote: "Approved for Midnight Blue 22nd birthday celebration; stock vases, LED candles, AV wall/sound rental, and backlit 22 backdrop confirmed.",
    approvedByName: "Event Manager",
    approvedByEmail: "eventmanager@demo.com",
    approvedAt: "2026-12-03T08:00:00.000Z",
    revisionAtApproval: 2,
    stockLines: angeloStockLines,
    customSpecs: [specAngelo],
    rentals: [
      {
        id: "rnt-angelo-1",
        eventId: "evt-angelo-22",
        vendorId: "sample-av",
        vendorName: "Hiraya Audiovisual",
        category: "AV supplier",
        itemName: "LED wall and sound system",
        contact: "bookings@hirayaav.ph · +63 917 555 0102",
        ApprovedRequestedQty: 1,
        directToVenue: true,
        notes: "4m × 2.5m P2.6 LED wall with dual line-array speakers and wireless mics; load-in at 10:00 AM.",
        bookingReference: "HRV-2026-1218",
        confirmationStatus: "Confirmed",
        eLetter: {
          supplierName: "Hiraya Audiovisual",
          supplierContact: "bookings@hirayaav.ph · +63 917 555 0102",
          eventTitle: "22nd Birthday Angelo Dondonayos",
          eventDates: "Dec 18, 2026, 6:00 PM – 11:30 PM",
          venue: "Metro Manila function hall",
          itemsSummary: "LED wall and sound system",
          quantity: 1,
          deliveryLocation: "Direct-to-Venue — Metro Manila function hall Service Bay",
          deliveryArrangements: "Supplier delivers directly to venue by 10:00 AM on Dec 18, 2026; Onsite Event Lead verifies setup.",
          returnArrangements: "Supplier strike pickup at venue after 11:30 PM; Onsite Event Lead confirms handback.",
          preparedByEmail: "warehouseops@demo.com",
          preparedByName: "Warehouse Operations Manager",
          preparedAt: "2026-12-03T09:00:00.000Z",
        },
      },
    ],
    crewAssignments: [],
    eventRoster: makeRoster(
      "evt-angelo-22",
      ["crew1@demo.com", "crew2@demo.com", "crew4@demo.com", "crew5@demo.com"],
      "2026-12-03T09:00:00.000Z",
    ),
    eventAssignments: angeloOnsite.eventAssignments,
    eventSchedules: angeloOnsite.eventSchedules,
    teamLeadEmail: "crew5@demo.com",
    teamLeadName: "Ground Crew 5",
    teamLeadExplicitlySelected: true,
    teamLeadHistory: [
      {
        id: "tlh-angelo-1",
        newLeadEmail: "crew5@demo.com",
        newLeadName: "Ground Crew 5",
        changedByEmail: "warehouseops@demo.com",
        changedByName: "Warehouse Operations Manager",
        changedAt: "2026-12-03T09:00:00.000Z",
        reason: "Onsite Event Lead assigned for 22nd Birthday Angelo Dondonayos.",
      },
    ],
    manifestPrepared: true,
    manifestPreparedAt: "2026-12-03T10:00:00.000Z",
    manifestPreparedBy: "Warehouse Operations Manager",
    loadingChecklist: angeloLoading,
    outboundDeparture: angeloDeparture,
    venueArrival: angeloVenueArrival,
    postEventPullOut: angeloPullOut,
    warehouseArrival: angeloWarehouseArrival,
    dispatchBatches: [{
      id: "OUT-0101-01",
      eventId: "evt-angelo-22",
      direction: "outbound",
      stage: "Returned",
      vehicleType: "Box truck",
      plateNumber: angeloDeparture.vehiclePlate,
      driverName: angeloDeparture.driverName,
      assignedCrewEmails: ["crew5@demo.com", "crew2@demo.com", "crew4@demo.com", "crew1@demo.com"],
      createdAt: "2026-12-18T04:00:00.000Z",
      createdByEmail: angeloWarehouse.email,
      createdByName: angeloWarehouse.name,
      loadedAt: angeloLoading.submittedAt,
      loadedByEmail: angeloLead.submittedByEmail,
      loadedByName: angeloLead.submittedByName,
      departedAt: angeloDeparture.confirmedAt,
      departedByEmail: angeloDeparture.confirmedByEmail,
      departedByName: angeloDeparture.confirmedByName,
      stockTransferredAt: angeloDeparture.confirmedAt,
      deliveredAt: angeloVenueArrival.submittedAt,
      deliveredByEmail: angeloLead.submittedByEmail,
      deliveredByName: angeloLead.submittedByName,
      venueArrival: angeloVenueArrival,
      postEventPullOut: angeloPullOut,
      returnStartedAt: angeloPullOut.confirmedAt,
      returnStartedByEmail: angeloLead.submittedByEmail,
      returnStartedByName: angeloLead.submittedByName,
      returnDepartedAt: "2026-12-18T16:00:00.000Z",
      returnDepartedByEmail: angeloLead.submittedByEmail,
      returnDepartedByName: angeloLead.submittedByName,
      warehouseArrival: angeloWarehouseArrival,
      returnedAt: "2026-12-18T17:20:00.000Z",
      updatedAt: "2026-12-18T17:20:00.000Z",
      items: angeloStockLines.map((line) => {
        const isCustom = line.category === "Custom Fabrication"
        return {
          manifestLineId: `${isCustom ? "fab" : "stk"}-${line.assetId}`,
          assetId: line.assetId,
          itemCode: line.assetCode,
          name: isCustom ? `${line.name} (Custom Fabrication)` : line.name,
          kind: isCustom ? "Custom Fabrication" : "Stock",
          plannedQty: line.approvedRequestedQty,
          actualQty: line.loadedQty,
          returnPlannedQty: line.loadedQty,
          returnActualQty: line.returnedQty,
          returnCounted: true,
          returnShortageQty: 0,
          returnDamagedQty: 0,
        }
      }),
    }],
    returnChecklist: {
      ...angeloLead,
      submittedAt: "2026-12-18T17:25:00.000Z",
      notes: "All 37 cargo units were returned and counted. No losses or damage reported.",
    },
    warehouseClosed: true,
    closedByEmail: angeloLead.submittedByEmail,
    closedByName: angeloLead.submittedByName,
    closedAt: "2026-12-18T17:25:00.000Z",
    closeoutNotes: "Completed after all return counts and the final audit were saved.",
    isPreviewSeed: true,
    moodBoardNotes: "Midnight Blue lounge layout for 100 guests. 12 glass vases and 24 LED candles on cocktail and VIP tables; backlit 22 backdrop centered behind main stage.",
    moodBoardPins: [
      { id: "pin-angelo-1", title: "Midnight Blue", image: "/event-manager-images/newyear.jpg", x: 5, y: 5, width: 300, rotation: -1 },
      { id: "pin-angelo-2", title: "Clear glass vase", image: "/event-manager-images/cutouts/evtast-0016.webp", x: 46, y: 12, width: 180, rotation: 1 },
    ],
  }
  const fabAngelo = makeFabJob({
    id: "fab-angelo-22",
    eventId: "evt-angelo-22",
    eventTitle: "22nd Birthday Angelo Dondonayos",
    eventDateKey: "2026-12-18",
    spec: specAngelo,
    leadEmail: "crew4@demo.com",
    crewEmails: ["crew4@demo.com"],
    startDateTime: "2026-12-15T09:00",
    endDateTime: "2026-12-15T17:00",
    createdAt: "2026-12-03T09:00:00.000Z",
  })
  const angeloVerificationAt = "2026-12-16T02:00:00.000Z"
  const angeloVerificationPhoto = specAngelo.referenceImages[0]
  const angeloVerificationNote = "Full build verified against the approved design and released for loading. Sample photo for demonstration."
  Object.assign(fabAngelo, {
    status: "Ready to Load",
    completedQty: specAngelo.requestedQty,
    progressPercent: 100,
    verifiedPhotoUrl: angeloVerificationPhoto,
    verificationNotes: angeloVerificationNote,
    verifiedByEmail: angeloWarehouse.email,
    verifiedByName: angeloWarehouse.name,
    verifiedAt: angeloVerificationAt,
    releasedForLoading: true,
    updatedAt: angeloVerificationAt,
    assignments: fabAngelo.assignments?.map((assignment) => ({
      ...assignment,
      status: "Completed",
      progressPercent: 100,
      updatedAt: "2026-12-15T09:00:00.000Z",
    })),
    submissions: [{
      id: "verification-angelo-1",
      jobId: fabAngelo.id,
      eventId: fabAngelo.eventId,
      round: 1,
      submittedByEmail: "crew4@demo.com",
      submittedByName: "Ground Crew 4",
      submittedAt: "2026-12-15T09:00:00.000Z",
      completedQty: specAngelo.requestedQty,
      photoUrls: [angeloVerificationPhoto],
      summary: "Backdrop fabricated and tested.",
    }],
    approval: {
      submissionId: "verification-angelo-1",
      verifiedByEmail: angeloWarehouse.email,
      verifiedByName: angeloWarehouse.name,
      verifiedAt: angeloVerificationAt,
      checklist: { fullQuantityFinished: true, matchesClientApprovedSpec: true, correctionsResolved: true },
      notes: angeloVerificationNote,
    },
  } satisfies Partial<FabricationJob>)

  // Event 2: 23rd Birthday Silky Francisco (Feb 11, 2027)
  const specSilky: CustomFabricationSpec = {
    id: "cust-silky-arch",
    name: "Floral welcome arch",
    requestedQty: 1,
    dimensions: "2.6m H × 2.2m W × 0.5m D",
    materials: "Powder-coated champagne aluminum arch frame, high-density floral foam cages, silk-and-fresh blush florals",
    colors: "Blush Rose (#E8B4B8), Cream (#FAF3E8) & Sage (#7D8E74)",
    finish: "Satin champagne frame with concealed greenery ties",
    buildInstructions: "Assemble two-piece arch with weighted lawn baseplates; hydrate floral foam 4 hours before venue load-in.",
    referenceImages: ["/event-manager-images/garden.jpg"],
    estimatedHoursPerUnitOrSet: 8,
    estimateBasis: "per-unit",
  }
  const silkyOnsite = makeOnsiteDutiesAndSchedules(
    "evt-silky-23",
    "crew6@demo.com",
    ["crew6@demo.com", "crew3@demo.com", "crew1@demo.com", "crew5@demo.com"],
    "2027-02-11T13:00",
    "2027-02-11T23:00",
  )
  const orderSilky: WarehouseOrderRequest = {
    id: "ORD-2027-0201",
    eventId: "evt-silky-23",
    projectId: "evt-silky-23",
    moodBoardId: "pitch:evt-silky-23",
    eventTitle: "23rd Birthday Silky Francisco",
    clientName: "Silky Francisco",
    clientEmail: "silky.francisco@example.ph",
    venue: "Alabang garden pavilion",
    venueLocation: SEED_EVENT_VENUE_LOCATIONS["evt-silky-23"],
    startDateTime: "2027-02-11T16:30",
    endDateTime: "2027-02-11T22:00",
    theme: "Blush Garden",
    pax: 80,
    approvalNote: "Approved for Blush Garden 23rd birthday at Alabang garden pavilion; floral arch, canopy lighting, and table florals locked.",
    approvedByName: "Event Manager",
    approvedByEmail: "eventmanager@demo.com",
    approvedAt: "2026-12-04T09:15:00.000Z",
    revisionAtApproval: 2,
    stockLines: [
      makeStockLine("evtast-0001", "Pink rose bouquet", 10),
      makeStockLine("evtast-0022", "Brass taper candle holder", 16),
    ],
    customSpecs: [specSilky],
    rentals: [
      {
        id: "rnt-silky-1",
        eventId: "evt-silky-23",
        vendorId: "sample-lighting",
        vendorName: "Sinag Stage Lighting",
        category: "Lighting supplier",
        itemName: "Clear canopy and festoon lights",
        contact: "ops@sinaglighting.ph · +63 917 555 0103",
        ApprovedRequestedQty: 1,
        directToVenue: true,
        notes: "12m × 10m clear-span canopy with warm 2700K festoon string lighting rigged overhead.",
        bookingReference: "SNG-2027-0211",
        confirmationStatus: "Confirmed",
        eLetter: {
          supplierName: "Sinag Stage Lighting",
          supplierContact: "ops@sinaglighting.ph · +63 917 555 0103",
          eventTitle: "23rd Birthday Silky Francisco",
          eventDates: "Feb 11, 2027, 4:30 PM – 10:00 PM",
          venue: "Alabang garden pavilion",
          itemsSummary: "Clear canopy and festoon lights",
          quantity: 1,
          deliveryLocation: "Direct-to-Venue — Alabang garden pavilion Lawn Gate",
          deliveryArrangements: "Supplier delivers and rigs canopy by 11:00 AM on Feb 11, 2027; Onsite Event Lead inspects lighting.",
          returnArrangements: "Supplier strike pickup at 10:30 PM after event; Onsite Event Lead confirms handback.",
          preparedByEmail: "warehouseops@demo.com",
          preparedByName: "Warehouse Operations Manager",
          preparedAt: "2026-12-04T09:30:00.000Z",
        },
      },
    ],
    crewAssignments: [],
    eventRoster: makeRoster(
      "evt-silky-23",
      ["crew1@demo.com", "crew3@demo.com", "crew5@demo.com", "crew6@demo.com"],
      "2026-12-04T09:30:00.000Z",
    ),
    eventAssignments: silkyOnsite.eventAssignments,
    eventSchedules: silkyOnsite.eventSchedules,
    teamLeadEmail: "crew6@demo.com",
    teamLeadName: "Ground Crew 6",
    teamLeadExplicitlySelected: true,
    teamLeadHistory: [
      {
        id: "tlh-silky-1",
        newLeadEmail: "crew6@demo.com",
        newLeadName: "Ground Crew 6",
        changedByEmail: "warehouseops@demo.com",
        changedByName: "Warehouse Operations Manager",
        changedAt: "2026-12-04T09:30:00.000Z",
        reason: "Onsite Event Lead assigned for 23rd Birthday Silky Francisco.",
      },
    ],
    manifestPrepared: true,
    manifestPreparedAt: "2026-12-04T10:30:00.000Z",
    manifestPreparedBy: "Warehouse Operations Manager",
    warehouseClosed: false,
    isPreviewSeed: true,
    moodBoardNotes: "Blush Garden twilight dinner for 80 guests. 10 floral centerpieces and 16 lanterns along the pavilion tables; floral welcome arch at garden entry.",
    moodBoardPins: [
      { id: "pin-silky-1", title: "Blush Garden", image: "/event-manager-images/garden.jpg", x: 6, y: 6, width: 300, rotation: -2 },
      { id: "pin-silky-2", title: "Pink rose bouquet", image: "/event-manager-images/cutouts/evtast-0001.webp", x: 48, y: 12, width: 180, rotation: 2 },
    ],
  }
  const fabSilky = makeFabJob({
    id: "fab-silky-23",
    eventId: "evt-silky-23",
    eventTitle: "23rd Birthday Silky Francisco",
    eventDateKey: "2027-02-11",
    spec: specSilky,
    leadEmail: "crew6@demo.com",
    crewEmails: ["crew6@demo.com"],
    startDateTime: "2027-02-08T09:00",
    endDateTime: "2027-02-08T17:00",
    createdAt: "2026-12-04T09:30:00.000Z",
  })

  // Event 3: 22nd Birthday Shunrenn Locaylocay (Feb 13, 2027)
  const specShunrenn: CustomFabricationSpec = {
    id: "cust-shunrenn-photowall",
    name: "Pixel-art photo wall",
    requestedQty: 1,
    dimensions: "2.4m H × 3.0m W × 0.4m D",
    materials: "Modular birch plywood grid, UV-printed 8-bit pixel tiles, anodized aluminum cleat frame",
    colors: "Charcoal (#1E1E24), Arcade Cyan (#22D3EE) & Neon Magenta (#EC4899)",
    finish: "Matte UV-sealed laminate for flash-free photography",
    buildInstructions: "Number rear modular panels 1–6 for rapid loft elevator transport; include sandbagged rear A-frame braces.",
    referenceImages: ["/event-manager-images/birthday.jpg"],
    estimatedHoursPerUnitOrSet: 8,
    estimateBasis: "per-unit",
  }
  const shunrennOnsite = makeOnsiteDutiesAndSchedules(
    "evt-shunrenn-22",
    "crew7@demo.com",
    ["crew7@demo.com", "crew2@demo.com", "crew1@demo.com", "crew3@demo.com"],
    "2027-02-13T13:00",
    "2027-02-13T23:30",
  )
  const orderShunrenn: WarehouseOrderRequest = {
    id: "ORD-2027-0202",
    eventId: "evt-shunrenn-22",
    projectId: "evt-shunrenn-22",
    moodBoardId: "pitch:evt-shunrenn-22",
    eventTitle: "22nd Birthday Shunrenn Locaylocay",
    clientName: "Shunrenn Locaylocay",
    clientEmail: "shunrenn.locaylocay@example.ph",
    venue: "Quezon City events loft",
    venueLocation: SEED_EVENT_VENUE_LOCATIONS["evt-shunrenn-22"],
    startDateTime: "2027-02-13T17:00",
    endDateTime: "2027-02-13T23:00",
    theme: "Retro Arcade",
    pax: 90,
    approvalNote: "Approved for Retro Arcade 22nd birthday at Quezon City events loft; cocktail tables, display stands, arcade cabinets, and pixel-art photo wall confirmed.",
    approvedByName: "Event Manager",
    approvedByEmail: "eventmanager@demo.com",
    approvedAt: "2026-12-05T10:30:00.000Z",
    revisionAtApproval: 2,
    stockLines: [
      makeStockLine("evtast-0010", "Pink foliage in white vase", 8),
      makeStockLine("evtast-0023", "Slender brass candle holder", 12),
    ],
    customSpecs: [specShunrenn],
    rentals: [
      {
        id: "rnt-shunrenn-1",
        eventId: "evt-shunrenn-22",
        vendorId: "sample-equipment",
        vendorName: "Bayanihan Equipment Rentals",
        category: "Equipment rental supplier",
        itemName: "Two arcade cabinets",
        contact: "rentals@bayanihanequip.ph · +63 917 555 0104",
        ApprovedRequestedQty: 2,
        directToVenue: true,
        notes: "2 upright retro multi-game arcade cabinets with dedicated surge-protected 220V power strips.",
        bookingReference: "BYN-2027-0213",
        confirmationStatus: "Confirmed",
        eLetter: {
          supplierName: "Bayanihan Equipment Rentals",
          supplierContact: "rentals@bayanihanequip.ph · +63 917 555 0104",
          eventTitle: "22nd Birthday Shunrenn Locaylocay",
          eventDates: "Feb 13, 2027, 5:00 PM – 11:00 PM",
          venue: "Quezon City events loft",
          itemsSummary: "Two arcade cabinets",
          quantity: 2,
          deliveryLocation: "Direct-to-Venue — Quezon City events loft Freight Lift",
          deliveryArrangements: "Supplier delivers two cabinets by 1:30 PM on Feb 13, 2027; Onsite Event Lead tests power-on.",
          returnArrangements: "Supplier pickup at 11:30 PM after party; Onsite Event Lead signs off unit count.",
          preparedByEmail: "warehouseops@demo.com",
          preparedByName: "Warehouse Operations Manager",
          preparedAt: "2026-12-05T11:00:00.000Z",
        },
      },
    ],
    crewAssignments: [],
    eventRoster: makeRoster(
      "evt-shunrenn-22",
      ["crew1@demo.com", "crew2@demo.com", "crew3@demo.com", "crew4@demo.com", "crew7@demo.com"],
      "2026-12-05T11:00:00.000Z",
    ),
    eventAssignments: shunrennOnsite.eventAssignments,
    eventSchedules: shunrennOnsite.eventSchedules,
    teamLeadEmail: "crew7@demo.com",
    teamLeadName: "Ground Crew 7",
    teamLeadExplicitlySelected: true,
    teamLeadHistory: [
      {
        id: "tlh-shunrenn-1",
        newLeadEmail: "crew7@demo.com",
        newLeadName: "Ground Crew 7",
        changedByEmail: "warehouseops@demo.com",
        changedByName: "Warehouse Operations Manager",
        changedAt: "2026-12-05T11:00:00.000Z",
        reason: "Onsite Event Lead assigned for 22nd Birthday Shunrenn Locaylocay.",
      },
    ],
    manifestPrepared: true,
    manifestPreparedAt: "2026-12-05T12:00:00.000Z",
    manifestPreparedBy: "Warehouse Operations Manager",
    warehouseClosed: false,
    isPreviewSeed: true,
    moodBoardNotes: "Retro Arcade evening party for 90 guests. 8 cocktail tables, 12 display stands for collectibles, two arcade cabinets, and pixel-art photo wall.",
    moodBoardPins: [
      { id: "pin-shunrenn-1", title: "Retro Arcade", image: "/event-manager-images/birthday.jpg", x: 5, y: 6, width: 300, rotation: 1 },
      { id: "pin-shunrenn-2", title: "Display centerpiece", image: "/event-manager-images/cutouts/evtast-0010.webp", x: 46, y: 14, width: 180, rotation: -1 },
    ],
  }
  const fabShunrenn = makeFabJob({
    id: "fab-shunrenn-22",
    eventId: "evt-shunrenn-22",
    eventTitle: "22nd Birthday Shunrenn Locaylocay",
    eventDateKey: "2027-02-13",
    spec: specShunrenn,
    leadEmail: "crew4@demo.com",
    crewEmails: ["crew4@demo.com"],
    startDateTime: "2027-02-09T09:00",
    endDateTime: "2027-02-09T17:00",
    createdAt: "2026-12-05T11:00:00.000Z",
  })

  // Event 4: 23rd Birthday Alexia Villaverde (Oct 27, 2027)
  const specAlexia: CustomFabricationSpec = {
    id: "cust-alexia-backdrop",
    name: "Mirrored 23 photo backdrop",
    requestedQty: 1,
    dimensions: "2.5m H × 3.2m W × 0.45m D",
    materials: "Shatter-resistant silver mirror acrylic panels, lilac lacquer trim, steel perimeter frame",
    colors: "Brushed Silver (#D4D4D8) & Soft Lilac (#C4B5FD)",
    finish: "High-gloss protective film on mirror face (peel onsite after load-in)",
    buildInstructions: "Transport in foam-lined A-frame crate; keep protective mirror film intact until Makati ballroom setup is complete.",
    referenceImages: ["/event-manager-images/corporate.jpg"],
    estimatedHoursPerUnitOrSet: 8,
    estimateBasis: "per-unit",
  }
  const alexiaOnsite = makeOnsiteDutiesAndSchedules(
    "evt-alexia-23",
    "crew5@demo.com",
    ["crew5@demo.com", "crew4@demo.com", "crew1@demo.com", "crew2@demo.com", "crew3@demo.com"],
    "2027-10-27T14:00",
    "2027-10-27T23:59",
  )
  const orderAlexia: WarehouseOrderRequest = {
    id: "ORD-2027-1001",
    eventId: "evt-alexia-23",
    projectId: "evt-alexia-23",
    moodBoardId: "pitch:evt-alexia-23",
    eventTitle: "23rd Birthday Alexia Villaverde",
    clientName: "Alexia Villaverde",
    clientEmail: "alexia.villaverde@example.ph",
    venue: "Makati ballroom",
    venueLocation: SEED_EVENT_VENUE_LOCATIONS["evt-alexia-23"],
    startDateTime: "2027-10-27T18:30",
    endDateTime: "2027-10-27T23:59",
    theme: "Silver & Lilac",
    pax: 120,
    approvalNote: "Approved for Silver & Lilac 23rd birthday at Makati ballroom; 15 table vases, 30 LED candles, dance floor & uplighting, and mirrored 23 backdrop confirmed.",
    approvedByName: "Event Manager",
    approvedByEmail: "eventmanager@demo.com",
    approvedAt: "2026-12-06T11:45:00.000Z",
    revisionAtApproval: 2,
    stockLines: [
      makeStockLine("evtast-0021", "Clear glass vase", 15),
      makeStockLine("evtast-0020", "Crystal candle holder", 30),
    ],
    customSpecs: [specAlexia],
    rentals: [
      {
        id: "rnt-alexia-1",
        eventId: "evt-alexia-23",
        vendorId: "sample-lighting",
        vendorName: "Sinag Stage Lighting",
        category: "Lighting supplier",
        itemName: "Dance floor and uplighting",
        contact: "ops@sinaglighting.ph · +63 917 555 0103",
        ApprovedRequestedQty: 1,
        directToVenue: true,
        notes: "6m × 6m seamless white-silver dance floor with 16 wireless lilac/warm-white perimeter uplights.",
        bookingReference: "SNG-2027-1027",
        confirmationStatus: "Confirmed",
        eLetter: {
          supplierName: "Sinag Stage Lighting",
          supplierContact: "ops@sinaglighting.ph · +63 917 555 0103",
          eventTitle: "23rd Birthday Alexia Villaverde",
          eventDates: "Oct 27, 2027, 6:30 PM – 11:59 PM",
          venue: "Makati ballroom",
          itemsSummary: "Dance floor and uplighting",
          quantity: 1,
          deliveryLocation: "Direct-to-Venue — Makati ballroom Loading Dock",
          deliveryArrangements: "Supplier delivers dance floor panels and uplights by 1:00 PM on Oct 27, 2027; Onsite Event Lead verifies layout.",
          returnArrangements: "Supplier strike pickup at midnight after event; Onsite Event Lead verifies handback.",
          preparedByEmail: "warehouseops@demo.com",
          preparedByName: "Warehouse Operations Manager",
          preparedAt: "2026-12-06T12:00:00.000Z",
        },
      },
    ],
    crewAssignments: [],
    eventRoster: makeRoster(
      "evt-alexia-23",
      ["crew1@demo.com", "crew2@demo.com", "crew3@demo.com", "crew4@demo.com", "crew5@demo.com", "crew6@demo.com"],
      "2026-12-06T12:00:00.000Z",
    ),
    eventAssignments: alexiaOnsite.eventAssignments,
    eventSchedules: alexiaOnsite.eventSchedules,
    teamLeadEmail: "crew5@demo.com",
    teamLeadName: "Ground Crew 5",
    teamLeadExplicitlySelected: true,
    teamLeadHistory: [
      {
        id: "tlh-alexia-1",
        newLeadEmail: "crew5@demo.com",
        newLeadName: "Ground Crew 5",
        changedByEmail: "warehouseops@demo.com",
        changedByName: "Warehouse Operations Manager",
        changedAt: "2026-12-06T12:00:00.000Z",
        reason: "Onsite Event Lead assigned for 23rd Birthday Alexia Villaverde.",
      },
    ],
    manifestPrepared: true,
    manifestPreparedAt: "2026-12-06T13:00:00.000Z",
    manifestPreparedBy: "Warehouse Operations Manager",
    warehouseClosed: false,
    isPreviewSeed: true,
    moodBoardNotes: "Silver & Lilac formal celebration for 120 guests. 15 table vases and 30 LED candles across 15 banquet tables; mirrored 23 photo backdrop at foyer.",
    moodBoardPins: [
      { id: "pin-alexia-1", title: "Silver & Lilac", image: "/event-manager-images/corporate.jpg", x: 6, y: 5, width: 300, rotation: -1 },
      { id: "pin-alexia-2", title: "Table vase", image: "/event-manager-images/cutouts/evtast-0021.webp", x: 47, y: 12, width: 180, rotation: 2 },
    ],
  }
  const fabAlexia = makeFabJob({
    id: "fab-alexia-23",
    eventId: "evt-alexia-23",
    eventTitle: "23rd Birthday Alexia Villaverde",
    eventDateKey: "2027-10-27",
    spec: specAlexia,
    leadEmail: "crew6@demo.com",
    crewEmails: ["crew6@demo.com"],
    startDateTime: "2027-10-24T09:00",
    endDateTime: "2027-10-24T17:00",
    createdAt: "2026-12-06T12:00:00.000Z",
  })

  return migrateOperationsStore({
    version: 2,
    vendors: buildSeedVendors(),
    leaveLetters: [],
    inventory,
    orderRequests: [orderAngelo, orderSilky, orderShunrenn, orderAlexia],
    fabricationJobs: [fabAngelo, fabSilky, fabShunrenn, fabAlexia],
    afterShiftPhotos: [],
    incidentReports: [],
    deficitQueue: [],
    acquisitions: [],
  })
}

export const PENDING_OPS_RECOVERY_KEY = "lumiere.operations.pendingOps.v1"

export interface DurablePendingOperation {
  id: string
  ownerAccountId: number | null
  opType: string
  payload: unknown
  createdAt: string
  version?: number
}

type DurableOperationHandler = (
  draft: OperationsStoreState,
  payload: unknown,
  ownerAccountId: number | null,
  createdAt?: string,
) => unknown

const durableOperationHandlers = new Map<string, DurableOperationHandler>()

export function registerDurableOperationHandler(
  opType: string,
  handler: DurableOperationHandler,
): void {
  durableOperationHandlers.set(opType, handler)
}

function isSameAccountOwner(
  ownerAccountId: number | string | null | undefined,
  activeAccountId: number | null,
): boolean {
  if (ownerAccountId == null || activeAccountId === null) return false
  return String(ownerAccountId) === String(activeAccountId)
}

function getCurrentSignedInAccountId(): number | null {
  if (typeof window === "undefined") return null
  try {
    const sid =
      window.sessionStorage?.getItem("lumiere.demo.currentSession") ??
      window.localStorage?.getItem("lumiere.demo.currentSession")
    if (!sid) return null
    const authRes = readAuthoritativeAuthState()
    if (!authRes.ok) return null
    const auth = authRes.state
    const ses = auth.sessions.find((s) => s.id === sid && s.status === "active") as
      | (typeof auth.sessions[number] & { expiresAt?: string })
      | undefined
    if (!ses) return null
    const now = Date.now()
    if (typeof ses.lastActivityAt === "number" && now - ses.lastActivityAt > 8 * 60 * 60 * 1000) {
      return null
    }
    if (typeof ses.expiresAt === "string" && new Date(ses.expiresAt).getTime() <= now) {
      return null
    }
    const acc = auth.accounts.find((a) => a.id === ses.accountId && a.status === "Active")
    return acc ? acc.id : null
  } catch {
    return null
  }
}

type RecoveryReadStatus = "valid" | "missing" | "corrupted" | "inaccessible"

function isValidDurablePendingOp(item: unknown): item is DurablePendingOperation {
  if (!item || typeof item !== "object") return false
  const candidate = item as Partial<DurablePendingOperation>
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.opType === "string" &&
    candidate.opType.length > 0 &&
    typeof candidate.createdAt === "string" &&
    (candidate.ownerAccountId === null || typeof candidate.ownerAccountId === "number")
  )
}

function readDurablePendingOpsWithStatus(): {
  status: RecoveryReadStatus
  entries: DurablePendingOperation[]
} {
  if (typeof window === "undefined") return { status: "missing", entries: [] }
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(PENDING_OPS_RECOVERY_KEY)
    if (raw === null) return { status: "missing", entries: [] }
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return { status: "corrupted", entries: [] }
    }
    const validEntries = parsed.filter(isValidDurablePendingOp)
    if (validEntries.length !== parsed.length) {
      return { status: "corrupted", entries: validEntries }
    }
    return { status: "valid", entries: validEntries }
  } catch {
    return { status: raw !== null ? "corrupted" : "inaccessible", entries: [] }
  }
}

function readDurablePendingOps(): DurablePendingOperation[] {
  return readDurablePendingOpsWithStatus().entries
}

function writeDurablePendingOps(entries: DurablePendingOperation[]): void {
  if (typeof window === "undefined") return
  if (entries.length === 0) {
    window.localStorage.removeItem(PENDING_OPS_RECOVERY_KEY)
    if (window.localStorage.getItem(PENDING_OPS_RECOVERY_KEY) !== null) {
      throw new Error("Failed to clear pending operations recovery queue.")
    }
    return
  }
  verifiedStorageSetItem(window.localStorage, PENDING_OPS_RECOVERY_KEY, JSON.stringify(entries))
}

function saveDurablePendingOp(entry: DurablePendingOperation): boolean {
  try {
    const read = readDurablePendingOpsWithStatus()
    if (read.status === "corrupted" || read.status === "inaccessible") {
      return false
    }
    const existing = read.entries.filter((e) => e.id !== entry.id)
    writeDurablePendingOps([...existing, entry])
    return true
  } catch {
    return false
  }
}

function clearDurablePendingOp(id: string): boolean {
  try {
    const read = readDurablePendingOpsWithStatus()
    if (read.status === "corrupted" || read.status === "inaccessible") {
      return false
    }
    const remaining = read.entries.filter((e) => e.id !== id)
    writeDurablePendingOps(remaining)
    return true
  } catch {
    return false
  }
}

export type OperationsAuthorizationAction =
  | "inventory:category:add"
  | "inventory:category:delete"
  | "inventory:item:create"
  | "inventory:item:update"
  | "inventory:item:delete"
  | "inventory:stock:adjust"
  | "replenishment:create"
  | "acquisition:order"
  | "acquisition:receive"
  | "vendor:create"
  | "vendor:update"
  | "vendor:delete"
  | "deployment:manage"
  | "deployment:crew"
  | "fabrication:manage"
  | "fabrication:crew"
  | "dispatch:manage"
  | "dispatch:crew"
  | "returns:manage"
  | "returns:crew"
  | "fulfillment:handoff"
  | "fulfillment:warehouse"
  | "rental:manage"
  | "system:internal"

export type OperationsAuthorizationPolicy = {
  action: OperationsAuthorizationAction
  allowedRoles: readonly string[]
  expectedOwnerAccountId?: number | null
  unauthorizedMessage: string
  customCheck?: (activeAccountId: number | null) => { ok: true } | { ok: false; error: string }
}

export function reconciliationPolicy(): OperationsAuthorizationPolicy {
  return {
    action: "system:internal",
    allowedRoles: [],
    unauthorizedMessage: "",
  }
}

export function operationPolicy(
  action: OperationsAuthorizationAction,
  scope:
    | "management"
    | "warehouse"
    | "field"
    | "event"
    | "checkpoint"
    | "crew"
    | "handoff"
    | "internal",
  label: string,
  actor?: { accountId?: string | number | null; email: string; name?: string; role?: string },
): OperationsAuthorizationPolicy {
  if (scope === "internal" || action === "system:internal") {
    return reconciliationPolicy()
  }
  const allowedRoles =
    scope === "handoff" || scope === "event"
      ? ["Event Manager", "System Admin"]
      : scope === "checkpoint" || scope === "crew" || scope === "field"
        ? ["Ground Crew", "Warehouse Operations Manager", "System Admin"]
        : action.startsWith("inventory:") || action.startsWith("replenishment:") || action.startsWith("vendor:") || action.startsWith("acquisition:")
          ? ["Warehouse Operations Manager"]
          : ["Warehouse Operations Manager", "System Admin"]
  return {
    action,
    allowedRoles,
    expectedOwnerAccountId: actor
      ? (resolveOpsAccountId({ accountId: actor.accountId, email: actor.email }) ?? null)
      : undefined,
    unauthorizedMessage: `You no longer have permission to ${label}.`,
  }
}

export function enforceOperationsAuthorization(
  policyInput: OperationsAuthorizationPolicy | (() => OperationsAuthorizationPolicy) | undefined,
  _context: "submit" | "retry",
): { ok: true; activeAccountId: number | null } | { ok: false; error: string } {
  const policy = typeof policyInput === "function" ? policyInput() : policyInput
  if (policy?.action === "system:internal") {
    return { ok: true, activeAccountId: null }
  }
  if (!policy) {
    return { ok: false, error: "This action could not be authorized safely." }
  }
  const authRes = readAuthoritativeAuthState()
  if (!authRes.ok) {
    return { ok: false, error: "Sign in again to continue." }
  }
  const activeAccountId = getCurrentSignedInAccountId()
  if (activeAccountId === null) {
    return { ok: false, error: "Sign in again to continue." }
  }
  if (
    policy.expectedOwnerAccountId != null &&
    String(policy.expectedOwnerAccountId) !== String(activeAccountId)
  ) {
    return { ok: false, error: "Sign in with the account that started this action." }
  }
  const acc = authRes.state.accounts.find(
    (a) => String(a.id) === String(activeAccountId) && a.status === "Active",
  )
  if (!acc || !policy.allowedRoles.includes(acc.role)) {
    return { ok: false, error: policy.unauthorizedMessage }
  }
  if (policy.customCheck) {
    const custom = policy.customCheck(activeAccountId)
    if (!custom.ok) return custom
  }
  return { ok: true, activeAccountId }
}

export const PENDING_WORKFLOW_AUDIT_KEY = "lumiere.operations.pendingAudits.v1"

export interface PendingWorkflowAuditEntry {
  operationId: string
  actor: WorkflowAuditActorInput
  fallbackRole?: "System Admin" | "Event Manager" | "Warehouse Operations Manager" | "Ground Crew" | "Executive" | "System"
  action: AuditAction
  target: AuditEvent["target"]
  description: string
  changes?: AuditChange[]
  createdAt: string
}

function isValidPendingWorkflowAudit(item: unknown): item is PendingWorkflowAuditEntry {
  if (!item || typeof item !== "object") return false
  const c = item as Partial<PendingWorkflowAuditEntry>
  return (
    typeof c.operationId === "string" &&
    c.operationId.length > 0 &&
    typeof c.action === "string" &&
    typeof c.description === "string" &&
    Boolean(c.target && typeof c.target === "object" && typeof c.target.id === "string") &&
    Boolean(c.actor && typeof c.actor === "object")
  )
}

function readPendingWorkflowAuditsWithStatus(): {
  status: RecoveryReadStatus
  entries: PendingWorkflowAuditEntry[]
} {
  if (typeof window === "undefined") return { status: "missing", entries: [] }
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(PENDING_WORKFLOW_AUDIT_KEY)
    if (raw === null) return { status: "missing", entries: [] }
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return { status: "corrupted", entries: [] }
    const valid = parsed.filter(isValidPendingWorkflowAudit)
    if (valid.length !== parsed.length) return { status: "corrupted", entries: valid }
    return { status: "valid", entries: valid }
  } catch {
    return { status: raw !== null ? "corrupted" : "inaccessible", entries: [] }
  }
}

export function savePendingWorkflowAudit(entry: PendingWorkflowAuditEntry): boolean {
  if (typeof window === "undefined") return true
  try {
    const read = readPendingWorkflowAuditsWithStatus()
    if (read.status === "corrupted" || read.status === "inaccessible") return false
    const next = [...read.entries.filter((e) => e.operationId !== entry.operationId), entry]
    verifiedStorageSetItem(window.localStorage, PENDING_WORKFLOW_AUDIT_KEY, JSON.stringify(next))
    return true
  } catch {
    return false
  }
}

export function clearPendingWorkflowAudit(operationId: string): boolean {
  if (typeof window === "undefined") return true
  try {
    const read = readPendingWorkflowAuditsWithStatus()
    if (read.status === "corrupted" || read.status === "inaccessible") return false
    const remaining = read.entries.filter((e) => e.operationId !== operationId)
    if (remaining.length === 0) {
      window.localStorage.removeItem(PENDING_WORKFLOW_AUDIT_KEY)
      return window.localStorage.getItem(PENDING_WORKFLOW_AUDIT_KEY) === null
    }
    verifiedStorageSetItem(window.localStorage, PENDING_WORKFLOW_AUDIT_KEY, JSON.stringify(remaining))
    return true
  } catch {
    return false
  }
}

export async function recordOperationsAuditWithRecovery(
  entry: PendingWorkflowAuditEntry,
  context?: StorageLockContext,
): Promise<{ ok: true } | { ok: false; error: string }> {
  savePendingWorkflowAudit(entry)
  try {
    await recordWorkflowAuditCoordinated(
      {
        actor: entry.actor,
        fallbackRole: entry.fallbackRole,
        action: entry.action,
        target: entry.target,
        description: entry.description,
        changes: entry.changes,
        operationId: entry.operationId,
        requirePersistence: true,
      },
      context,
    )
    clearPendingWorkflowAudit(entry.operationId)
    return { ok: true }
  } catch (err) {
    return {
      ok: false,
      error: getStorageErrorMessage(err, "Unable to save audit record. Please try again."),
    }
  }
}

export async function reconcilePendingOperationsAuditsCoordinated(
  context?: StorageLockContext,
): Promise<boolean> {
  return withOperationsAndAuthLocks(async (ctx) => {
    const read = readPendingWorkflowAuditsWithStatus()
    if (read.status === "corrupted" || read.status === "inaccessible") return false
    if (read.entries.length === 0) return true
    const authRes = readAuthoritativeAuthState()
    if (!authRes.ok) return false
    const authAudit = authRes.state.audit
    let allOk = true
    for (const entry of read.entries) {
      const exists = authAudit.some(
        (a) => a.operationId === entry.operationId && a.action === entry.action,
      )
      if (exists) {
        if (!clearPendingWorkflowAudit(entry.operationId)) allOk = false
        continue
      }
      try {
        await recordWorkflowAuditCoordinated(
          {
            actor: entry.actor,
            fallbackRole: entry.fallbackRole,
            action: entry.action,
            target: entry.target,
            description: entry.description,
            changes: entry.changes,
            operationId: entry.operationId,
            requirePersistence: true,
          },
          ctx,
        )
        if (!clearPendingWorkflowAudit(entry.operationId)) allOk = false
      } catch {
        allOk = false
      }
    }
    return allOk
  }, context)
}

type PendingOperationsEntry = {
  id: string
  ownerAccountId: number | null
  createdAtMs: number
  mutator: (draft: OperationsStoreState) => unknown
  options?: {
    operationId?: string
    targetKey?: string
    rollbackOnStorageFailure?: boolean
    policy?: OperationsAuthorizationPolicy | (() => OperationsAuthorizationPolicy)
    authorize?: (activeAccountId: number | null) => { ok: true } | { ok: false; error: string }
    precondition?: (draft: OperationsStoreState) => { ok: true } | { ok: false; error: string; superseded?: boolean }
    onPersistedAudit?: (draft: OperationsStoreState) => PendingWorkflowAuditEntry | null
    recovery?: { opType: string; payload: unknown; ownerAccountId?: number | null; operationId?: string }
  }
}

const lastCommittedTargetTimestamps = new Map<string, number>()

let cachedDirectory = getState().accounts
let cachedStoreRaw: string | null = null
let cachedStoreState: OperationsStoreState | null = null
let pendingMemoryState: OperationsStoreState | null = null
let pendingOperationsQueue: PendingOperationsEntry[] = []
let persistenceWarning: string | null = null
type OperationsReadStatus = "valid" | "missing" | "corrupted" | "inaccessible" | "unsupported"
let operationsStorageCorrupted = false
let lastOperationsReadStatus: OperationsReadStatus = "missing"

if (typeof window !== "undefined") {
  window.addEventListener(DEMO_STATE_RESET_EVENT, () => {
    cachedStoreRaw = null
    cachedStoreState = null
    pendingMemoryState = null
    pendingOperationsQueue = []
    persistenceWarning = null
    operationsStorageCorrupted = false
    lastOperationsReadStatus = "missing"
  })
}

export function getOperationsPersistenceWarning(): string | null {
  return persistenceWarning
}

export function hasUnsavedOperationsChanges(): boolean {
  return (
    pendingOperationsQueue.length > 0 ||
    readDurablePendingOps().length > 0 ||
    persistenceWarning !== null
  )
}

function setPersistenceWarningState(warning: string | null) {
  const changed = persistenceWarning !== warning
  persistenceWarning = warning
  if (changed && typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(OPERATIONS_PERSISTENCE_WARNING_EVENT, {
        detail: { warning },
      }),
    )
  }
}

export async function retryPersistOperationsStore(
  context?: StorageLockContext,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (typeof window === "undefined") {
    pendingMemoryState = null
    pendingOperationsQueue = []
    setPersistenceWarningState(null)
    return { ok: true }
  }

  return withStorageLock(
    LUMIERE_LOCK_OPS,
    async (ctx) => {
      const durableRead = readDurablePendingOpsWithStatus()
      if (durableRead.status === "corrupted" || durableRead.status === "inaccessible") {
        return { ok: false as const, error: STORAGE_MESSAGES.saveFailed }
      }
      const activeAccountId = getCurrentSignedInAccountId()
      const queued = [...pendingOperationsQueue].filter((e) =>
        isSameAccountOwner(e.ownerAccountId, activeAccountId),
      )
      const durableOps = durableRead.entries.filter(
        (d) =>
          isSameAccountOwner(d.ownerAccountId, activeAccountId) &&
          !queued.some((q) => q.id === d.id) &&
          durableOperationHandlers.has(d.opType),
      )

      if (queued.length === 0 && durableOps.length === 0) {
        const hasOtherAccountPending =
          pendingOperationsQueue.length > 0 || readDurablePendingOps().length > 0
        if (hasOtherAccountPending) {
          // Another account owns the pending operations; do not replay or discard them.
          return { ok: true as const }
        }
        if (!pendingMemoryState) {
          setPersistenceWarningState(null)
          return { ok: true as const }
        }
        // Re-read the latest persisted store and re-run migration instead of writing a stale snapshot.
        pendingMemoryState = null
        cachedStoreRaw = null
        cachedStoreState = null
        setPersistenceWarningState(null)
        readOperationsStore()
        if (persistenceWarning) {
          return { ok: false as const, error: persistenceWarning }
        }
        return { ok: true as const }
      }

      // Always base retries on the latest authoritative persisted state, never a stale full snapshot.
      const prevPending = pendingMemoryState
      pendingMemoryState = null
      cachedStoreRaw = null
      cachedStoreState = null

      try {
        let latest = readPersistedOperationsStore()
        if (!isAuthoritativeOperationsStoreReadable()) {
          pendingMemoryState = prevPending
          const errMsg =
            lastOperationsReadStatus === "inaccessible"
              ? persistenceWarning ?? STORAGE_MESSAGES.unavailable
              : STORAGE_MESSAGES.saveFailed
          setPersistenceWarningState(errMsg)
          return { ok: false as const, error: errMsg }
        }

        const applyAndPersist = (
          entryId: string,
          runMutator: (draft: OperationsStoreState) => unknown,
        ): { ok: true } | { ok: false; error: string; superseded?: boolean } => {
          if (latest.appliedOperationIds?.includes(entryId)) {
            clearDurablePendingOp(entryId)
            return { ok: true }
          }
          const clone =
            typeof structuredClone === "function"
              ? structuredClone(latest)
              : (JSON.parse(JSON.stringify(latest)) as OperationsStoreState)
          const prevStock = new Map(
            clone.inventory.map((item) => [
              item.assetId,
              { total: item.totalStock, avail: item.availableStock, rev: item.stockRevision ?? 0 },
            ]),
          )
          const originalLinks = captureOperationLinks(clone)
          const outcome = runMutator(clone)
          if (
            outcome &&
            typeof outcome === "object" &&
            "ok" in outcome &&
            (outcome as { ok: unknown }).ok === false
          ) {
            const errMsg =
              "error" in outcome && typeof (outcome as { error: unknown }).error === "string"
                ? (outcome as { error: string }).error
                : STORAGE_MESSAGES.conflict
            const superseded =
              "superseded" in outcome && Boolean((outcome as { superseded?: unknown }).superseded)
            return { ok: false, error: errMsg, superseded }
          }
          for (const item of clone.inventory) {
            const prev = prevStock.get(item.assetId)
            if (
              prev &&
              (item.totalStock !== prev.total || item.availableStock !== prev.avail) &&
              (item.stockRevision ?? 0) === prev.rev
            ) {
              item.stockRevision = prev.rev + 1
            }
          }
          clone.appliedOperationIds = [
            entryId,
            ...(clone.appliedOperationIds ?? []).filter((id) => id !== entryId),
          ].slice(0, 1000)
          backfillOperationsAccountIds(clone, undefined, originalLinks)
          const serialized = JSON.stringify(clone)
          verifiedStorageSetItem(window.localStorage, OPERATIONS_STORAGE_KEY, serialized)
          latest = clone
          cachedStoreRaw = serialized
          cachedStoreState = clone
          clearDurablePendingOp(entryId)
          return { ok: true }
        }

        let firstConflictError: string | null = null
        for (let i = 0; i < queued.length; i += 1) {
          const entry = queued[i]
          const policyCheck = enforceOperationsAuthorization(
            entry.options?.policy,
            "retry",
          )
          if (!policyCheck.ok) {
            if (!firstConflictError) firstConflictError = policyCheck.error
            continue
          }
          if (activeAccountId === null || !isSameAccountOwner(entry.ownerAccountId, activeAccountId)) {
            if (!firstConflictError) {
              firstConflictError = "Sign in with the account that started this action."
            }
            continue
          }
          if (entry.options?.authorize) {
            const authCheck = entry.options.authorize(activeAccountId)
            if (!authCheck.ok) {
              if (!firstConflictError) firstConflictError = authCheck.error
              continue
            }
          }
          if (entry.options?.targetKey) {
            const lastCommitted = lastCommittedTargetTimestamps.get(entry.options.targetKey)
            if (lastCommitted !== undefined && entry.createdAtMs < lastCommitted) {
              pendingOperationsQueue = pendingOperationsQueue.filter((e) => e.id !== entry.id)
              clearDurablePendingOp(entry.id)
              if (!firstConflictError) {
                firstConflictError = "This record has changed. Review it before trying again."
              }
              continue
            }
          }
          try {
            const res = applyAndPersist(entry.id, (draft) => {
              if (entry.options?.precondition) {
                const pre = entry.options.precondition(draft)
                if (!pre.ok) return pre
              }
              return entry.mutator(draft)
            })
            if (!res.ok) {
              if (res.superseded) {
                pendingOperationsQueue = pendingOperationsQueue.filter((e) => e.id !== entry.id)
                clearDurablePendingOp(entry.id)
              }
              if (!firstConflictError) firstConflictError = res.error
              continue
            }
            if (entry.options?.onPersistedAudit) {
              const auditEntry = entry.options.onPersistedAudit(latest)
              if (auditEntry) {
                savePendingWorkflowAudit(auditEntry)
              }
            }
            pendingOperationsQueue = pendingOperationsQueue.filter((e) => e.id !== entry.id)
          } catch (err) {
            pendingMemoryState = prevPending
            const msg = getStorageErrorMessage(err, OPERATIONS_PERSISTENCE_WARNING_TEXT)
            setPersistenceWarningState(msg)
            return { ok: false as const, error: msg }
          }
        }

        for (const dOp of durableOps) {
          if (dOp.version !== undefined && dOp.version !== 1) {
            if (!firstConflictError) {
              firstConflictError = "This action could not be recovered safely."
            }
            continue
          }
          const handler = durableOperationHandlers.get(dOp.opType)
          if (!handler) continue
          try {
            const res = applyAndPersist(dOp.id, (draft) =>
              handler(draft, dOp.payload, dOp.ownerAccountId, dOp.createdAt),
            )
            if (!res.ok) {
              if (res.superseded) {
                clearDurablePendingOp(dOp.id)
              }
              if (!firstConflictError) firstConflictError = res.error
              continue
            }
          } catch (err) {
            const msg = getStorageErrorMessage(err, OPERATIONS_PERSISTENCE_WARNING_TEXT)
            setPersistenceWarningState(msg)
            return { ok: false as const, error: msg }
          }
        }

        if (firstConflictError) {
          syncCatalogAssetsFromInventory(latest.inventory)
          setPersistenceWarningState(firstConflictError)
          window.dispatchEvent(new CustomEvent(OPERATIONS_EVENT))
          return { ok: false as const, error: firstConflictError }
        }

        pendingMemoryState = null
        syncCatalogAssetsFromInventory(latest.inventory)
        if (pendingOperationsQueue.length === 0 && readDurablePendingOps().length === 0) {
          setPersistenceWarningState(null)
        }
        await reconcilePendingOperationsAuditsCoordinated(ctx)
        window.dispatchEvent(new CustomEvent(OPERATIONS_EVENT))
        if (typeof BroadcastChannel !== "undefined") {
          try {
            const ch = new BroadcastChannel("lumiere.operations.sync")
            ch.postMessage({ key: OPERATIONS_STORAGE_KEY })
            ch.close()
          } catch {
            // Ignore BroadcastChannel errors
          }
        }
        return { ok: true as const }
      } catch (err) {
        pendingMemoryState = prevPending
        const msg = getStorageErrorMessage(err, OPERATIONS_PERSISTENCE_WARNING_TEXT)
        setPersistenceWarningState(msg)
        return { ok: false as const, error: msg }
      }
    },
    context,
  )
}

export async function reconcileDurablePendingOperationsCoordinated(
  context?: StorageLockContext,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const durableRead = readDurablePendingOpsWithStatus()
  if (durableRead.status === "corrupted" || durableRead.status === "inaccessible") {
    return { ok: false, error: STORAGE_MESSAGES.saveFailed }
  }
  const activeAccountId = getCurrentSignedInAccountId()
  if (activeAccountId === null) {
    return { ok: true }
  }
  const durableOps = durableRead.entries.filter(
    (d) =>
      isSameAccountOwner(d.ownerAccountId, activeAccountId) &&
      durableOperationHandlers.has(d.opType),
  )
  if (durableOps.length === 0) return { ok: true }
  return retryPersistOperationsStore(context)
}

if (typeof window !== "undefined") {
  window.addEventListener("lumiere-auth-signed-in", () => {
    void reconcileDurablePendingOperationsCoordinated()
  })
}

export function useOperationsPersistenceWarning(): {
  warning: string | null
  retry: () => Promise<{ ok: true } | { ok: false; error: string }>
} {
  const [warning, setWarning] = useState<string | null>(() =>
    getOperationsPersistenceWarning(),
  )

  useEffect(() => {
    const sync = () => setWarning(getOperationsPersistenceWarning())
    window.addEventListener(OPERATIONS_PERSISTENCE_WARNING_EVENT, sync)
    window.addEventListener(OPERATIONS_EVENT, sync)
    return () => {
      window.removeEventListener(OPERATIONS_PERSISTENCE_WARNING_EVENT, sync)
      window.removeEventListener(OPERATIONS_EVENT, sync)
    }
  }, [])

  return {
    warning,
    retry: retryPersistOperationsStore,
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function isOptionalObjectArray(
  value: unknown,
  requiredKeys?: string[],
  allRequiredKeys?: string[],
): boolean {
  if (value === undefined) return true
  if (!Array.isArray(value)) return false
  for (const entry of value) {
    if (!isPlainObject(entry)) return false
    if (requiredKeys && requiredKeys.length > 0) {
      const hasValidKey = requiredKeys.some(
        (k) => typeof entry[k] === "string" && (entry[k] as string).length > 0,
      )
      if (!hasValidKey) return false
    }
    if (allRequiredKeys && allRequiredKeys.length > 0) {
      const hasAllKeys = allRequiredKeys.every(
        (k) => typeof entry[k] === "string" && (entry[k] as string).length > 0,
      )
      if (!hasAllKeys) return false
    }
  }
  return true
}

function isOptionalPlainObject(value: unknown, allRequiredKeys?: string[]): boolean {
  if (value === undefined || value === null) return true
  if (!isPlainObject(value)) return false
  if (allRequiredKeys && allRequiredKeys.length > 0) {
    return allRequiredKeys.every(
      (k) => typeof value[k] === "string" && (value[k] as string).length > 0,
    )
  }
  return true
}

function isValidOperationsStoreShape(parsed: unknown): parsed is OperationsStoreState {
  if (!isPlainObject(parsed)) return false
  if (!Array.isArray(parsed.orderRequests) || !Array.isArray(parsed.inventory)) {
    return false
  }
  for (const item of parsed.inventory) {
    if (!isPlainObject(item) || typeof item.assetId !== "string" || !item.assetId) {
      return false
    }
  }
  for (const ord of parsed.orderRequests) {
    if (!isPlainObject(ord) || typeof ord.eventId !== "string" || !ord.eventId) {
      return false
    }
    if (
      !isOptionalObjectArray(ord.stockLines, ["assetId"]) ||
      !isOptionalObjectArray(ord.rentals, ["id"]) ||
      !isOptionalObjectArray(ord.crewAssignments, ["id", "crewEmail"]) ||
      !isOptionalObjectArray(ord.eventRoster, ["crewEmail", "crewName", "email", "name"]) ||
      !isOptionalObjectArray(ord.eventAssignments, ["id", "crewEmail"]) ||
      !isOptionalObjectArray(ord.eventSchedules, ["crewEmail", "id"]) ||
      !isOptionalObjectArray(ord.teamLeadHistory, ["id", "newLeadEmail"], ["changedAt"]) ||
      !isOptionalObjectArray(ord.loadingChecklistHistory, undefined, ["submittedAt", "submittedByEmail"]) ||
      !isOptionalObjectArray(ord.returnChecklistHistory, undefined, ["submittedAt", "submittedByEmail"]) ||
      !isOptionalObjectArray(ord.dispatchBatches, ["id"]) ||
      !isOptionalObjectArray(ord.migrationReviewFlags, ["code", "id"]) ||
      !isOptionalObjectArray(ord.migrationResolutionHistory, undefined, ["id", "resolvedAt"]) ||
      !isOptionalObjectArray(ord.eventContributions, undefined, ["id", "crewEmail", "manilaDate"])
    ) {
      return false
    }
    if (
      !isOptionalPlainObject(ord.outboundDeparture, ["confirmedAt", "confirmedByEmail"]) ||
      !isOptionalPlainObject(ord.venueArrival, ["submittedAt", "submittedByEmail"]) ||
      !isOptionalPlainObject(ord.pullOutConfirmation) ||
      !isOptionalPlainObject(ord.postEventPullOut, ["confirmedAt", "confirmedByEmail"]) ||
      !isOptionalPlainObject(ord.warehouseArrival, ["submittedAt", "submittedByEmail"]) ||
      !isOptionalPlainObject(ord.returnChecklist, ["submittedAt", "submittedByEmail"]) ||
      !isOptionalPlainObject(ord.loadingChecklist, ["submittedAt", "submittedByEmail"])
    ) {
      return false
    }
    if (Array.isArray(ord.dispatchBatches)) {
      for (const batch of ord.dispatchBatches) {
        if (isPlainObject(batch) && batch.items !== undefined) {
          if (!isOptionalObjectArray(batch.items, ["manifestLineId", "assetId", "itemCode"], ["name"])) {
            return false
          }
          for (const item of batch.items as Record<string, unknown>[]) {
            if (typeof item.plannedQty !== "number" || !Number.isFinite(item.plannedQty)) {
              return false
            }
          }
        }
      }
    }
  }
  const optionalArrays = [
    "fabricationJobs",
    "afterShiftPhotos",
    "incidentReports",
    "deficitQueue",
    "acquisitions",
    "vendors",
    "cancelledEvents",
    "leaveLetters",
    "crewNotificationDeliveries",
    "customInventoryCategories",
    "deletedInventoryCategories",
    "stockAdjustments",
    "appliedOperationIds",
    "deletedVendorIds",
  ] as const
  for (const key of optionalArrays) {
    if (parsed[key] !== undefined && !Array.isArray(parsed[key])) {
      return false
    }
  }
  if (Array.isArray(parsed.fabricationJobs)) {
    for (const job of parsed.fabricationJobs) {
      if (!isPlainObject(job) || typeof job.id !== "string" || !job.id) return false
      if (
        !isOptionalObjectArray(job.submissions, ["id"]) ||
        !isOptionalObjectArray(job.correctionRequests, ["id"]) ||
        !isOptionalObjectArray(job.schedules, ["crewEmail", "id"]) ||
        !isOptionalObjectArray(job.assignments, ["id"]) ||
        !isOptionalObjectArray(job.contributions, undefined, ["id", "crewEmail", "manilaDate"]) ||
        !isOptionalObjectArray(job.groupProgressReports, undefined, ["id", "manilaDate"]) ||
        !isOptionalObjectArray(job.migrationReviewFlags, ["code"]) ||
        !isOptionalObjectArray(job.migrationResolutionHistory, undefined, ["id", "resolvedAt"])
      ) {
        return false
      }
    }
  }
  if (Array.isArray(parsed.vendors)) {
    for (const v of parsed.vendors) {
      if (!isPlainObject(v) || typeof v.id !== "string" || !v.id) return false
    }
  }
  if (
    !isOptionalObjectArray(parsed.stockAdjustments, ["id"]) ||
    !isOptionalObjectArray(parsed.afterShiftPhotos, ["id"]) ||
    !isOptionalObjectArray(parsed.incidentReports, ["id"]) ||
    !isOptionalObjectArray(parsed.deficitQueue, ["id"]) ||
    !isOptionalObjectArray(parsed.acquisitions, ["id"])
  ) {
    return false
  }
  if (
    parsed.deletedInventoryCategoryTimestamps !== undefined &&
    !isPlainObject(parsed.deletedInventoryCategoryTimestamps)
  ) {
    return false
  }
  if (parsed.categoryGenerations !== undefined && !isPlainObject(parsed.categoryGenerations)) {
    return false
  }
  return true
}

function readPersistedOperationsStore(): OperationsStoreState {
  const directory = getState().accounts
  if (directory !== cachedDirectory) {
    cachedDirectory = directory
    if (pendingMemoryState) pendingMemoryState = backfillOperationsAccountIds(pendingMemoryState).state
    if (cachedStoreState) cachedStoreState = backfillOperationsAccountIds(cachedStoreState).state
  }
  if (typeof window === "undefined") {
    const initial = buildInitialOperationsStore()
    syncCatalogAssetsFromInventory(initial.inventory)
    return initial
  }
  let raw: string | null = null
  let readAttempted = false
  try {
    raw = window.localStorage.getItem(OPERATIONS_STORAGE_KEY)
    readAttempted = true
    if (raw && raw === cachedStoreRaw && cachedStoreState) {
      operationsStorageCorrupted = false
      lastOperationsReadStatus = "valid"
      return cachedStoreState
    }
    if (raw === null) {
      operationsStorageCorrupted = false
      lastOperationsReadStatus = "missing"
      const seeded = buildInitialOperationsStore()
      const serialized = JSON.stringify(seeded)
      verifiedStorageSetItem(window.localStorage, OPERATIONS_STORAGE_KEY, serialized)
      cachedStoreRaw = serialized
      cachedStoreState = seeded
      lastOperationsReadStatus = "valid"
      syncCatalogAssetsFromInventory(seeded.inventory)
      return seeded
    }
    const parsed = JSON.parse(raw) as OperationsStoreState & { schemaVersion?: unknown }
    if (!isValidOperationsStoreShape(parsed)) {
      // Preserve malformed stored data in localStorage; never overwrite with demo seed.
      operationsStorageCorrupted = true
      lastOperationsReadStatus = "corrupted"
      const fallback = cachedStoreState ?? buildInitialOperationsStore()
      cachedStoreState = fallback
      syncCatalogAssetsFromInventory(fallback.inventory)
      setPersistenceWarningState(STORAGE_MESSAGES.saveFailed)
      return fallback
    }
    if (typeof parsed.schemaVersion === "number" && parsed.schemaVersion > 1) {
      operationsStorageCorrupted = true
      lastOperationsReadStatus = "unsupported"
      const fallback = cachedStoreState ?? buildInitialOperationsStore()
      cachedStoreState = fallback
      syncCatalogAssetsFromInventory(fallback.inventory)
      setPersistenceWarningState(STORAGE_MESSAGES.saveFailed)
      return fallback
    }
    operationsStorageCorrupted = false
    lastOperationsReadStatus = "valid"
    const migrated = migrateOperationsStore(parsed)
    const migratedRaw = JSON.stringify(migrated)
    if (migratedRaw !== raw) {
      try {
        verifiedStorageSetItem(window.localStorage, OPERATIONS_STORAGE_KEY, migratedRaw)
        cachedStoreRaw = migratedRaw
        cachedStoreState = migrated
        if (pendingOperationsQueue.length === 0) {
          pendingMemoryState = null
          setPersistenceWarningState(null)
        }
      } catch (err) {
        cachedStoreRaw = raw
        cachedStoreState = migrated
        pendingMemoryState = migrated
        setPersistenceWarningState(getStorageErrorMessage(err, OPERATIONS_PERSISTENCE_WARNING_TEXT))
      }
    } else {
      cachedStoreRaw = raw
      cachedStoreState = migrated
    }
    syncCatalogAssetsFromInventory(migrated.inventory)
    return migrated
  } catch (err) {
    if (raw !== null) {
      operationsStorageCorrupted = true
      lastOperationsReadStatus = "corrupted"
    } else if (!readAttempted) {
      lastOperationsReadStatus = "inaccessible"
    } else {
      // Seeding initial store failed to write
      lastOperationsReadStatus = "inaccessible"
    }
    setPersistenceWarningState(getStorageErrorMessage(err, STORAGE_MESSAGES.saveFailed))
    if (cachedStoreState) return cachedStoreState
    const fallback = buildInitialOperationsStore()
    cachedStoreRaw = null
    cachedStoreState = fallback
    syncCatalogAssetsFromInventory(fallback.inventory)
    return fallback
  }
}

export function isAuthoritativeOperationsStoreReadable(): boolean {
  if (typeof window === "undefined") return true
  return (
    !operationsStorageCorrupted &&
    (lastOperationsReadStatus === "valid" || lastOperationsReadStatus === "missing")
  )
}

export function readAuthoritativeOperationsStore():
  | { ok: true; state: OperationsStoreState }
  | { ok: false; status: OperationsReadStatus; error: string } {
  const state = readPersistedOperationsStore()
  if (!isAuthoritativeOperationsStoreReadable()) {
    return {
      ok: false,
      status: lastOperationsReadStatus,
      error:
        lastOperationsReadStatus === "inaccessible"
          ? STORAGE_MESSAGES.unavailable
          : STORAGE_MESSAGES.saveFailed,
    }
  }
  return { ok: true, state }
}

export function readOperationsStore(): OperationsStoreState {
  // Always return confirmed persisted state (or cached read-only view on temporary read failure),
  // never uncommitted pending mutations.
  return readPersistedOperationsStore()
}

export function isOperationsStorageCorrupted(): boolean {
  return operationsStorageCorrupted
}

export function writeOperationsStore(
  next: OperationsStoreState,
  options?: { rollbackOnStorageFailure?: boolean },
): OperationsStoreState {
  if (typeof window !== "undefined") {
    if (
      operationsStorageCorrupted ||
      lastOperationsReadStatus === "inaccessible" ||
      lastOperationsReadStatus === "unsupported"
    ) {
      const err = new Error(
        lastOperationsReadStatus === "inaccessible"
          ? "Operations storage is inaccessible and cannot be overwritten."
          : "Operations storage is corrupted and cannot be overwritten.",
      )
      if (options?.rollbackOnStorageFailure) {
        throw err
      }
      setPersistenceWarningState(
        lastOperationsReadStatus === "inaccessible"
          ? STORAGE_MESSAGES.unavailable
          : STORAGE_MESSAGES.saveFailed,
      )
      return cachedStoreState ?? next
    }
    const serialized = JSON.stringify(next)
    try {
      verifiedStorageSetItem(window.localStorage, OPERATIONS_STORAGE_KEY, serialized)
      cachedStoreRaw = serialized
      cachedStoreState = next
      if (pendingOperationsQueue.length === 0) {
        pendingMemoryState = null
        setPersistenceWarningState(null)
      }
      syncCatalogAssetsFromInventory(next.inventory)
      window.dispatchEvent(new CustomEvent(OPERATIONS_EVENT))
      if (typeof BroadcastChannel !== "undefined") {
        try {
          const ch = new BroadcastChannel("lumiere.operations.sync")
          ch.postMessage({ key: OPERATIONS_STORAGE_KEY })
          ch.close()
        } catch {
          // Ignore BroadcastChannel errors
        }
      }
      return next
    } catch (err) {
      if (options?.rollbackOnStorageFailure) {
        throw err
      }
      // Preserve previously saved localStorage records and surface the explicit persistence warning.
      pendingMemoryState = next
      syncCatalogAssetsFromInventory(next.inventory)
      setPersistenceWarningState(getStorageErrorMessage(err, OPERATIONS_PERSISTENCE_WARNING_TEXT))
      window.dispatchEvent(new CustomEvent(OPERATIONS_EVENT))
      return next
    }
  }
  syncCatalogAssetsFromInventory(next.inventory)
  return next
}

export function mutateOperationsStore<T>(
  mutator: (draft: OperationsStoreState) => T,
  options?: {
    operationId?: string
    targetKey?: string
    rollbackOnStorageFailure?: boolean
    policy?: OperationsAuthorizationPolicy | (() => OperationsAuthorizationPolicy)
    authorize?: (activeAccountId: number | null) => { ok: true } | { ok: false; error: string }
    precondition?: (draft: OperationsStoreState) => { ok: true } | { ok: false; error: string; superseded?: boolean }
    onPersistedAudit?: (draft: OperationsStoreState) => PendingWorkflowAuditEntry | null
    recovery?: { opType: string; payload: unknown; ownerAccountId?: number | null; operationId?: string }
  },
): T {
  const policyCheck = enforceOperationsAuthorization(
    options?.policy,
    "submit",
  )
  if (!policyCheck.ok) {
    return {
      ...policyCheck,
      savedToStorage: false,
    } as T
  }
  if (options?.authorize) {
    const authCheck = options.authorize(getCurrentSignedInAccountId())
    if (!authCheck.ok) {
      return {
        ...authCheck,
        savedToStorage: false,
      } as T
    }
  }
  // Always read the latest authoritative persisted state, never a stale pendingMemoryState snapshot.
  const current = readPersistedOperationsStore()
  if (
    operationsStorageCorrupted ||
    (typeof window !== "undefined" &&
      lastOperationsReadStatus !== "valid" &&
      lastOperationsReadStatus !== "missing")
  ) {
    const errMsg =
      lastOperationsReadStatus === "inaccessible"
        ? persistenceWarning ?? STORAGE_MESSAGES.unavailable
        : STORAGE_MESSAGES.saveFailed
    if (options?.rollbackOnStorageFailure) {
      throw new Error(errMsg)
    }
    return {
      ok: false,
      error: errMsg,
      savedToStorage: false,
      persistenceWarning: errMsg,
    } as T
  }
  const clone =
    typeof structuredClone === "function"
      ? structuredClone(current)
      : (JSON.parse(JSON.stringify(current)) as OperationsStoreState)
  const prevStock = new Map(
    clone.inventory.map((item) => [
      item.assetId,
      { total: item.totalStock, avail: item.availableStock, rev: item.stockRevision ?? 0 },
    ]),
  )
  const originalLinks = captureOperationLinks(clone)
  const result = mutator(clone)
  if (
    result &&
    typeof result === "object" &&
    "ok" in result &&
    (result as { ok: unknown }).ok === false
  ) {
    return result
  }
  for (const item of clone.inventory) {
    const prev = prevStock.get(item.assetId)
    if (
      prev &&
      (item.totalStock !== prev.total || item.availableStock !== prev.avail) &&
      (item.stockRevision ?? 0) === prev.rev
    ) {
      item.stockRevision = prev.rev + 1
    }
  }
  const logicalOpId = options?.recovery?.operationId ?? options?.operationId
  if (logicalOpId) {
    clone.appliedOperationIds = [
      logicalOpId,
      ...(clone.appliedOperationIds ?? []).filter((id) => id !== logicalOpId),
    ].slice(0, 1000)
  }
  backfillOperationsAccountIds(clone, undefined, originalLinks)
  const prevWarning = persistenceWarning
  const prevPendingCount = pendingOperationsQueue.length
  let writeFailed = false
  if (typeof window !== "undefined") {
    const serialized = JSON.stringify(clone)
    try {
      verifiedStorageSetItem(window.localStorage, OPERATIONS_STORAGE_KEY, serialized)
      cachedStoreRaw = serialized
      cachedStoreState = clone
      if (logicalOpId) {
        pendingOperationsQueue = pendingOperationsQueue.filter((e) => e.id !== logicalOpId)
        clearDurablePendingOp(logicalOpId)
      }
      if (options?.targetKey) {
        lastCommittedTargetTimestamps.set(options.targetKey, Date.now())
        pendingOperationsQueue = pendingOperationsQueue.filter(
          (e) => e.options?.targetKey !== options.targetKey,
        )
      }
      if (
        (prevPendingCount === 0 || pendingOperationsQueue.length === 0) &&
        readDurablePendingOps().length === 0
      ) {
        pendingMemoryState = null
        setPersistenceWarningState(null)
      }
      syncCatalogAssetsFromInventory(clone.inventory)
      window.dispatchEvent(new CustomEvent(OPERATIONS_EVENT))
      if (typeof BroadcastChannel !== "undefined") {
        try {
          const ch = new BroadcastChannel("lumiere.operations.sync")
          ch.postMessage({ key: OPERATIONS_STORAGE_KEY })
          ch.close()
        } catch {
          // Ignore BroadcastChannel errors
        }
      }
    } catch (err) {
      if (options?.rollbackOnStorageFailure) {
        throw err
      }
      writeFailed = true
      setPersistenceWarningState(getStorageErrorMessage(err, OPERATIONS_PERSISTENCE_WARNING_TEXT))
      window.dispatchEvent(new CustomEvent(OPERATIONS_EVENT))
    }
  } else {
    syncCatalogAssetsFromInventory(clone.inventory)
  }
  if (writeFailed) {
    const ownerAccountId =
      options?.recovery?.ownerAccountId ?? getCurrentSignedInAccountId()
    const opId =
      logicalOpId ?? `pending-op-${Date.now()}-${pendingOperationsQueue.length + 1}`
    pendingOperationsQueue = [
      ...pendingOperationsQueue.filter((e) => e.id !== opId),
      {
        id: opId,
        ownerAccountId,
        createdAtMs: Date.now(),
        mutator,
        options,
      },
    ]
    if (options?.recovery) {
      saveDurablePendingOp({
        id: opId,
        ownerAccountId,
        opType: options.recovery.opType,
        payload: options.recovery.payload,
        createdAt: new Date().toISOString(),
      })
    }
    if (result && typeof result === "object" && "ok" in result) {
      return {
        ...result,
        savedToStorage: false,
        persistenceWarning: persistenceWarning ?? prevWarning,
      } as T
    }
  }
  if (result && typeof result === "object" && "ok" in result) {
    return {
      ...result,
      savedToStorage: true,
    } as T
  }
  return result
}

export async function mutateOperationsStoreCoordinated<T>(
  mutator: (draft: OperationsStoreState) => T,
  options?: {
    operationId?: string
    targetKey?: string
    rollbackOnStorageFailure?: boolean
    policy?: OperationsAuthorizationPolicy | (() => OperationsAuthorizationPolicy)
    authorize?: (activeAccountId: number | null) => { ok: true } | { ok: false; error: string }
    precondition?: (draft: OperationsStoreState) => { ok: true } | { ok: false; error: string; superseded?: boolean }
    onPersistedAudit?: (draft: OperationsStoreState) => PendingWorkflowAuditEntry | null
    recovery?: { opType: string; payload: unknown; ownerAccountId?: number | null; operationId?: string }
  },
  context?: StorageLockContext,
): Promise<T> {
  return withStorageLock(
    LUMIERE_LOCK_OPS,
    () => mutateOperationsStore(mutator, options),
    context,
  )
}

export function subscribeOperationsStore(
  onStoreChange: () => void,
): () => void {
  if (typeof window === "undefined") {
    return () => { }
  }
  const onStorage = (e: StorageEvent) => {
    if (
      !e.key ||
      e.key === OPERATIONS_STORAGE_KEY ||
      e.key === "lumiere.demo.store"
    ) {
      onStoreChange()
    }
  }
  const onDemoReset = () => {
    cachedStoreRaw = null
    cachedStoreState = null
    pendingMemoryState = null
    persistenceWarning = null
    onStoreChange()
  }
  const onVisibility = () => {
    if (document.visibilityState === "visible") {
      onStoreChange()
    }
  }
  let channel: BroadcastChannel | null = null
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel("lumiere.operations.sync")
      channel.onmessage = () => onStoreChange()
    } catch {
      channel = null
    }
  }
  window.addEventListener(OPERATIONS_EVENT, onStoreChange)
  window.addEventListener(DEMO_STATE_RESET_EVENT, onDemoReset)
  window.addEventListener("storage", onStorage)
  window.addEventListener("focus", onStoreChange)
  document.addEventListener("visibilitychange", onVisibility)
  const unsubAuth = subscribe(onStoreChange)
  return () => {
    window.removeEventListener(OPERATIONS_EVENT, onStoreChange)
    window.removeEventListener(DEMO_STATE_RESET_EVENT, onDemoReset)
    window.removeEventListener("storage", onStorage)
    window.removeEventListener("focus", onStoreChange)
    document.removeEventListener("visibilitychange", onVisibility)
    channel?.close()
    unsubAuth()
  }
}

export function useOperationsStore(): OperationsStoreState {
  return useSyncExternalStore(
    subscribeOperationsStore,
    readOperationsStore,
    readOperationsStore,
  )
}

/**
 * Returns all active Ground Crew accounts provisioned by System Admin in `src/auth/store.ts`.
 */
export function getAvailableGroundCrewAccounts(): {
  id: string
  name: string
  email: string
  status: string
}[] {
  const authStore = getState()
  return authStore.accounts
    .filter(
      (u) =>
        u.role === "Ground Crew" && !u.deletedAt && u.status === "Active",
    )
    .map((u) => ({
      id: String(u.id),
      name: accountName(u),
      email: u.email.toLowerCase(),
      status: u.status,
    }))
}

/**
 * Computes the authoritative Dispatch Manifest lines for an event:
 * - Stock items where `releasedForLoadQty > 0`
 * - Custom fabrication items that have passed verification (`status === "Ready to Load"` and `releasedForLoading === true`),
 *   deduplicated by `customItemId` and keeping `plannedQty` synchronized with `job.spec.requestedQty`.
 * - Flags any custom item whose legacy `Ready to Load` status has an unresolved `LEGACY_APPROVAL_MISSING_EVIDENCE` review flag.
 */
export function getTripItemDamageSummary(
  incidentReports: OperationsStoreState["incidentReports"],
  order: WarehouseOrderRequest,
  batch: DispatchBatchRecord,
  tripItem: DispatchBatchRecord["items"][number],
) {
  const tripAccountableQty =
    batch.direction === "outbound"
      ? (tripItem.returnPlannedQty ?? (tripItem.actualQty > 0 ? tripItem.actualQty : tripItem.plannedQty))
      : tripItem.plannedQty
  const existingDamageAllocated = incidentReports
    .filter(
      (r) =>
        r.eventId === order.eventId &&
        r.reportType === "Damage" &&
        r.resolutionType !== "Recovered" &&
        ((tripItem.assetId && r.lineId === tripItem.assetId) ||
          r.lineId === tripItem.manifestLineId ||
          r.itemCode === tripItem.itemCode ||
          r.itemName === tripItem.name),
    )
    .reduce((sum, r) => {
      if (r.tripAllocations && r.tripAllocations.length > 0) {
        return (
          sum +
          r.tripAllocations
            .filter((a) => a.batchId === batch.id)
            .reduce((s, a) => s + a.quantity, 0)
        )
      }
      return r.batchId === batch.id ? sum + (Number(r.quantity) || 0) : sum
    }, 0)
  return {
    tripAccountableQty,
    existingDamageAllocated,
    remainingDamageCapacity: Math.max(0, tripAccountableQty - existingDamageAllocated),
    isExcessive: existingDamageAllocated > tripAccountableQty,
  }
}

export function getOrderLineDispatchedQty(
  order: WarehouseOrderRequest,
  line: WarehouseOrderRequest["stockLines"][number],
): number {
  if (order.outboundDeparture) {
    return Math.max(line.dispatchedQty ?? 0, line.loadedQty)
  }
  if (typeof line.dispatchedQty === "number") {
    return Math.min(line.loadedQty, line.dispatchedQty)
  }
  const batchDispatched = (order.dispatchBatches ?? [])
    .filter(
      (b) =>
        !b.deletedAt &&
        b.stage !== "Cancelled" &&
        b.direction === "outbound" &&
        (b.stage === "Outbound in transit" ||
          b.stage === "In Transit" ||
          b.stage === "Delivered" ||
          b.stage === "Return loading" ||
          b.stage === "Return in transit" ||
          b.stage === "Returned" ||
          Boolean(b.departedAt)),
    )
    .reduce(
      (sum, b) =>
        sum +
        b.items
          .filter((item) => (item.assetId ?? item.manifestLineId) === line.assetId)
          .reduce((s, item) => s + item.actualQty, 0),
      0,
    )
  return Math.min(line.loadedQty, batchDispatched)
}

export function getDispatchCompletionBlockers(order: WarehouseOrderRequest): {
  missingChecklist: boolean
  unverifiedReturnLines: WarehouseOrderRequest["stockLines"]
  unresolvedTrips: DispatchBatchRecord[]
} {
  const missingChecklist = !order.returnChecklist
  const unverifiedReturnLines = order.stockLines.filter(
    (line) => line.loadedQty > 0 && (!line.returnCounted || line.legacyReturnUncertain),
  )
  const activeTrips = (order.dispatchBatches ?? []).filter(
    (b) => !b.deletedAt && b.stage !== "Cancelled",
  )
  const unresolvedTrips = activeTrips.filter((b) => b.stage !== "Returned")
  return {
    missingChecklist,
    unverifiedReturnLines,
    unresolvedTrips,
  }
}

export function tryAutoCompleteWarehouseDispatch(
  draft: OperationsStoreState,
  order: WarehouseOrderRequest,
  actor: OpsActor,
  closeoutNotes?: string,
): { completed: boolean; alreadyClosed?: boolean } {
  if (order.warehouseClosed) {
    return { completed: false, alreadyClosed: true }
  }
  const { missingChecklist, unverifiedReturnLines, unresolvedTrips } =
    getDispatchCompletionBlockers(order)
  if (
    missingChecklist ||
    unverifiedReturnLines.length > 0 ||
    unresolvedTrips.length > 0
  ) {
    return { completed: false }
  }

  const now = new Date().toISOString()
  order.warehouseClosed = true
  order.closedByAccountId = resolveOpsAccountId(actor)
  order.closedByEmail = actor.email
  order.closedByName = actor.name
  order.closedAt = now
  order.closeoutNotes =
    closeoutNotes?.trim() ||
    "Automatically completed after return trips, final return checklist, and all physical return counts were finalized."

  for (const line of order.stockLines) {
    const inv = draft.inventory.find(
      (i) => i.assetId === line.assetId || i.assetCode === line.assetCode,
    )
    if (inv && line.loadedQty > 0 && (line.returnedQty > 0 || line.returnCounted)) {
      const alreadyTransferred = draft.incidentReports
        .filter(
          (r) =>
            r.eventId === order.eventId &&
            (r.lineId === line.assetId ||
              r.itemCode === line.assetCode ||
              r.itemName === line.name),
        )
        .reduce((sum, r) => sum + (r.transferredFromDispatchedQty ?? 0), 0)
      const dispatchedQty = getOrderLineDispatchedQty(order, line)
      const remainingToRelease = Math.max(0, dispatchedQty - alreadyTransferred)
      inv.dispatchedStock = Math.max(0, inv.dispatchedStock - remainingToRelease)
      inv.availableStock = Math.max(
        0,
        inv.totalStock -
        inv.allocatedStock -
        inv.dispatchedStock -
        inv.damagedCount -
        inv.missingCount,
      )
    }
  }

  void v51ContractApis.closeWarehouseEvent(order.eventId, {
    closedByEmail: actor.email,
    closedByName: actor.name,
    notes: order.closeoutNotes,
  })

  return { completed: true, alreadyClosed: false }
}

export function canUpdateManifestBeforeDeparture(
  order: WarehouseOrderRequest,
): boolean {
  return !(
    order.warehouseClosed ||
    order.outboundDeparture ||
    order.dispatchBatches?.some((batch) => Boolean(batch.departedAt))
  )
}

export function archiveAndInvalidateLoadingChecklist(
  order: WarehouseOrderRequest,
  reason?: string,
  now = new Date().toISOString(),
): void {
  const existing = order.loadingChecklist
  if (!existing) return
  const history = order.loadingChecklistHistory ?? []
  const alreadyArchived = history.some(
    (h) =>
      h.submittedAt === existing.submittedAt &&
      h.submittedByEmail === existing.submittedByEmail &&
      (h.submittedByAccountId === undefined ||
        existing.submittedByAccountId === undefined ||
        h.submittedByAccountId === existing.submittedByAccountId),
  )
  if (!alreadyArchived) {
    order.loadingChecklistHistory = [
      ...history,
      {
        ...existing,
        ...(reason ? { invalidationReason: reason, invalidatedAt: now } : {}),
      },
    ]
  }
  order.loadingChecklist = undefined
}

export function autoReleaseApprovedOrderManifest(
  draft: Pick<OperationsStoreState, "inventory">,
  order: WarehouseOrderRequest,
  actorLabel = "Auto-released on approval",
  now = new Date().toISOString(),
): boolean {
  if (!canUpdateManifestBeforeDeparture(order)) return false

  let changed = false
  let releasedChanged = false

  for (const line of order.stockLines) {
    if (line.category === "Custom Fabrication") continue

    if (
      !line.requiresWarehouseRelease &&
      !order.manifestPrepared &&
      line.allocatedQty === 0 &&
      line.deficitQty === 0 &&
      line.approvedRequestedQty > 0
    ) {
      const inv = draft.inventory.find((item) => item.assetId === line.assetId)
      const available = inv ? Math.max(0, inv.availableStock) : 0
      const addAlloc = Math.min(line.approvedRequestedQty, available)
      line.allocatedQty = addAlloc
      line.deficitQty = Math.max(0, line.approvedRequestedQty - addAlloc)
      if (inv && addAlloc > 0) {
        inv.allocatedStock += addAlloc
        inv.availableStock = Math.max(0, inv.availableStock - addAlloc)
      }
      changed = true
    }

    if (line.requiresWarehouseRelease) {
      line.requiresWarehouseRelease = false
      changed = true
    }

    const targetReleased = Math.max(
      line.allocatedQty,
      Number(line.loadedQty) || 0,
      Number(line.dispatchedQty) || 0,
    )
    if (line.releasedForLoadQty !== targetReleased) {
      line.releasedForLoadQty = targetReleased
      releasedChanged = true
      changed = true
    }
  }

  const hasStockLines = order.stockLines.some(
    (line) => line.category !== "Custom Fabrication" && line.approvedRequestedQty > 0,
  )
  if (changed || (!order.manifestPrepared && hasStockLines)) {
    order.manifestPrepared = true
    order.manifestPreparedAt = order.manifestPreparedAt || order.approvedAt || now
    order.manifestPreparedBy = order.manifestPreparedBy || actorLabel
  }

  if (releasedChanged && order.loadingChecklist) {
    archiveAndInvalidateLoadingChecklist(
      order,
      "Released loading quantities normalized to match stock allocations.",
      now,
    )
  }

  return changed
}

export function getStockLinePlannedLoadQty(stock: StockAllocationLine): number {
  return stock.requiresWarehouseRelease || stock.releasedForLoadQty > 0
    ? stock.releasedForLoadQty
    : stock.allocatedQty
}

export function getEventManifestLines(
  state: OperationsStoreState,
  eventId: string,
): ManifestLineItem[] {
  const order = state.orderRequests.find((o) => o.eventId === eventId)
  if (!order) return []

  const orderLoadingRecorded = Boolean(
    order.loadingChecklist || order.outboundDeparture || order.warehouseClosed,
  )
  const lines: ManifestLineItem[] = []

  for (const stock of order.stockLines) {
    if (stock.category === "Custom Fabrication") continue
    const planned = getStockLinePlannedLoadQty(stock)
    if (planned > 0) {
      lines.push({
        lineId: `stk-${stock.assetId}`,
        sourceType: "stock",
        sourceId: stock.assetId,
        code: stock.assetCode,
        name: stock.name,
        category: stock.category,
        unit: stock.unit,
        plannedQty: planned,
        requestedQty: stock.approvedRequestedQty,
        missingQty: stock.deficitQty,
        loadedQty: stock.loadedQty,
        loadingCounted: Boolean(
          stock.loadingCounted ||
          stock.loadedQty > 0 ||
          stock.loadingVerified ||
          orderLoadingRecorded,
        ),
        returnedQty: stock.returnedQty,
        returnCounted: Boolean(stock.returnCounted),
        legacyReturnUncertain: Boolean(stock.legacyReturnUncertain),
        shortfallQty: Math.max(0, planned - stock.loadedQty),
        loadingNotes: stock.notes,
      })
    }
  }

  // Deduplicate Ready to Load custom jobs by customItemId
  const readyJobsByCustomItem = new Map<string, FabricationJob>()
  for (const job of state.fabricationJobs) {
    if (
      job.eventId === eventId &&
      job.status === "Ready to Load" &&
      job.releasedForLoading
    ) {
      const prev = readyJobsByCustomItem.get(job.customItemId)
      if (!prev || job.updatedAt >= prev.updatedAt) {
        readyJobsByCustomItem.set(job.customItemId, job)
      }
    }
  }

  for (const job of readyJobsByCustomItem.values()) {
    const existingCustomLine = order.stockLines.find(
      (s) => s.assetId === job.customItemId,
    )
    const planned = job.spec.requestedQty
    const loaded = existingCustomLine
      ? Math.min(planned, existingCustomLine.loadedQty)
      : 0
    const returned = existingCustomLine
      ? Math.min(loaded, existingCustomLine.returnedQty)
      : 0

    const legacyApprovalFlag = (job.migrationReviewFlags ?? []).find(
      (f) =>
        !f.resolvedAt &&
        (f.code === "LEGACY_APPROVAL_MISSING_EVIDENCE" ||
          f.blockingActions.includes("loading-signoff")),
    )

    lines.push({
      lineId: `fab-${job.customItemId}`,
      sourceType: "custom",
      sourceId: job.customItemId,
      code: `FAB-${job.id.slice(-4).toUpperCase()}`,
      name: `${job.spec.name} (Custom Fabrication)`,
      category: "Custom Fabrication",
      unit: "unit",
      plannedQty: planned,
      loadedQty: loaded,
      loadingCounted: Boolean(
        existingCustomLine?.loadingCounted ||
        loaded > 0 ||
        existingCustomLine?.loadingVerified ||
        orderLoadingRecorded,
      ),
      returnedQty: returned,
      returnCounted: Boolean(existingCustomLine?.returnCounted),
      legacyReturnUncertain: Boolean(existingCustomLine?.legacyReturnUncertain),
      shortfallQty: Math.max(0, planned - loaded),
      loadingNotes: `Dimensions: ${job.spec.dimensions || "Not specified"}`,
      ...(legacyApprovalFlag
        ? {
          blockedByLegacyReview: true,
          legacyReviewReason: legacyApprovalFlag.message,
        }
        : {}),
    })
  }

  return lines
}
