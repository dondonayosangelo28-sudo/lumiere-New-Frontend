import { assets as catalogAssets, type Brief, type Project } from "../features/event-manager/model"
import { resolveOpsAccountId } from "./identity-helpers"
import { rentalVendors } from "../features/event-manager/rentals/rental-catalog"
import { oldSystemApis, v51ContractApis } from "./apiClients"
import type {
  CustomFabricationSpec,
  DispatchBatchRecord,
  EventRentalRecord,
  FabricationJob,
  OperationsStoreState,
  StockAllocationLine,
  WarehouseOrderRequest,
} from "./types"
import {
  operationPolicy,
  archiveAndInvalidateLoadingChecklist,
  autoReleaseApprovedOrderManifest,
  canUpdateManifestBeforeDeparture,
  mutateOperationsStoreCoordinated,
  type OpsActor,
} from "./store-core"

function reserveApprovedStock(
  draft: OperationsStoreState,
  order: WarehouseOrderRequest,
  line: StockAllocationLine,
) {
  const inventory = draft.inventory.find((item) => item.assetId === line.assetId)
  const previous = line.allocatedQty
  const available = inventory ? Math.max(0, inventory.availableStock) : 0
  const requested = Math.max(0, line.approvedRequestedQty)
  const nextAllocated =
    requested <= previous ? requested : Math.min(requested, previous + available)
  const delta = nextAllocated - previous

  line.allocatedQty = nextAllocated
  line.deficitQty = Math.max(0, requested - nextAllocated)
  line.requiresWarehouseRelease = false

  if (inventory && delta !== 0) {
    inventory.allocatedStock = Math.max(0, inventory.allocatedStock + delta)
    inventory.availableStock = Math.max(0, inventory.availableStock - delta)
  }

  const deficit = draft.deficitQueue.find((entry) =>
    entry.eventId === order.eventId && entry.assetId === line.assetId && entry.status !== "Fulfilled",
  )
  if (deficit) {
    deficit.requiredQty = line.approvedRequestedQty
    deficit.shortageQty = line.deficitQty
    deficit.initialShortageQty = Math.max(deficit.initialShortageQty ?? 0, line.deficitQty)
    if (line.deficitQty === 0) {
      deficit.status = "Fulfilled"
      deficit.resolvedAt = new Date().toISOString()
    }
  } else if (line.deficitQty > 0) {
    draft.deficitQueue.unshift({
      id: `DEF-${encodeURIComponent(order.eventId)}-${encodeURIComponent(line.assetId)}-${Date.now()}`,
      eventId: order.eventId,
      eventTitle: order.eventTitle,
      assetId: line.assetId,
      assetCode: line.assetCode,
      assetName: line.name,
      category: line.category,
      requiredQty: line.approvedRequestedQty,
      shortageQty: line.deficitQty,
      initialShortageQty: line.deficitQty,
      urgency: line.deficitQty >= 10 ? "High" : "Standard",
      status: "Open",
      createdAt: new Date().toISOString(),
    })
  }
}

export type WarehouseRevisionRelation =
  | "missing_order"
  | "matches"
  | "warehouse_older"
  | "warehouse_newer"
  | "invalid_revision"

export function isValidRevisionNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
}

export function compareWarehouseOrderRevision(
  approvedRevision: number,
  order: Pick<WarehouseOrderRequest, "revisionAtApproval"> | null | undefined,
): WarehouseRevisionRelation {
  if (!order) return "missing_order"
  if (!isValidRevisionNumber(approvedRevision) || !isValidRevisionNumber(order.revisionAtApproval)) {
    return "invalid_revision"
  }
  if (order.revisionAtApproval === approvedRevision) return "matches"
  if (order.revisionAtApproval < approvedRevision) return "warehouse_older"
  return "warehouse_newer"
}

function normalizeSyncText(value: string | null | undefined): string {
  return (value ?? "").trim()
}

function areSyncDatesEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  const sa = (a ?? "").trim()
  const sb = (b ?? "").trim()
  if (sa === sb) return true
  if (!sa || !sb) return false
  const msA = Date.parse(sa)
  const msB = Date.parse(sb)
  return Number.isFinite(msA) && Number.isFinite(msB) && msA === msB
}

function areVenueLocationsEqual(
  a: WarehouseOrderRequest["venueLocation"] | undefined,
  b: Brief["venueLocation"] | undefined,
): boolean {
  if (!b) return true
  if (!a) return false
  return (
    Math.abs(a.latitude - b.latitude) < 1e-6 &&
    Math.abs(a.longitude - b.longitude) < 1e-6 &&
    normalizeSyncText(a.name) === normalizeSyncText(b.name) &&
    normalizeSyncText(a.address) === normalizeSyncText(b.address)
  )
}

export function isWarehouseOrderSynchronizedWithProject(
  order: WarehouseOrderRequest | null | undefined,
  project: Pick<Project, "id" | "revision" | "brief" | "approvalNote">,
  fabricationJobs?: FabricationJob[],
): boolean {
  if (!order || compareWarehouseOrderRevision(project.revision, order) !== "matches") {
    return false
  }

  // 0. Validate shared Event Manager -> Warehouse event metadata (excluding confidential fields)
  const brief = project.brief
  if (
    normalizeSyncText(order.eventTitle) !== normalizeSyncText(brief.title) ||
    normalizeSyncText(order.clientName) !== normalizeSyncText(brief.client) ||
    normalizeSyncText(order.clientEmail).toLowerCase() !== normalizeSyncText(brief.clientEmail).toLowerCase() ||
    normalizeSyncText(order.venue) !== normalizeSyncText(brief.venue) ||
    !areVenueLocationsEqual(order.venueLocation, brief.venueLocation) ||
    !areSyncDatesEqual(order.startDateTime, brief.start) ||
    !areSyncDatesEqual(order.endDateTime, brief.end) ||
    normalizeSyncText(order.theme) !== normalizeSyncText(brief.theme) ||
    Number(order.pax) !== Number(brief.pax)
  ) {
    return false
  }
  const expectedApprovalNote = normalizeSyncText(project.approvalNote)
  if (expectedApprovalNote && normalizeSyncText(order.approvalNote) !== expectedApprovalNote) {
    return false
  }
  const expectedNotes = normalizeSyncText(brief.notes)
  if (expectedNotes && normalizeSyncText(order.moodBoardNotes) !== expectedNotes) {
    return false
  }

  // 1. Validate inventory requirements & detect missing, unexpected, or duplicate stock lines
  const reqs = project.brief.requirements ?? []
  const stockByAsset = new Map<string, StockAllocationLine>()
  for (const line of order.stockLines) {
    if (line.category === "Custom Fabrication") continue
    if (stockByAsset.has(line.assetId)) {
      return false
    }
    stockByAsset.set(line.assetId, line)
  }
  if (stockByAsset.size !== reqs.length) {
    return false
  }
  if (reqs.some((req) => stockByAsset.get(req.assetId)?.approvedRequestedQty !== req.quantity)) {
    return false
  }

  // 2. Validate custom asset specifications, quantities, and corresponding fabrication jobs
  const customItems = project.brief.customItems ?? []
  const specById = new Map<string, CustomFabricationSpec>()
  for (const spec of order.customSpecs ?? []) {
    if (specById.has(spec.id)) {
      return false
    }
    specById.set(spec.id, spec)
  }
  if (specById.size !== customItems.length) {
    return false
  }
  for (const ci of customItems) {
    const expectedQty = Math.max(1, ci.quantity || 1)
    const spec = specById.get(ci.id)
    if (!spec || spec.requestedQty !== expectedQty) {
      return false
    }
  }
  if (fabricationJobs) {
    const eventJobs = fabricationJobs.filter((j) => j.eventId === project.id)
    const jobByCustomId = new Map<string, FabricationJob>()
    for (const job of eventJobs) {
      if (jobByCustomId.has(job.customItemId)) {
        return false
      }
      jobByCustomId.set(job.customItemId, job)
    }
    if (jobByCustomId.size !== customItems.length) {
      return false
    }
    for (const ci of customItems) {
      const expectedQty = Math.max(1, ci.quantity || 1)
      const job = jobByCustomId.get(ci.id)
      if (!job || job.spec.requestedQty !== expectedQty) {
        return false
      }
    }
  }

  // 3. Validate rental identities, quantities, and supplier identity
  const rentals = project.brief.rentals ?? []
  const rentalById = new Map<string, EventRentalRecord>()
  for (const rental of order.rentals ?? []) {
    if (rentalById.has(rental.id)) {
      return false
    }
    rentalById.set(rental.id, rental)
  }
  if (rentalById.size !== rentals.length) {
    return false
  }
  for (const r of rentals) {
    const existingRental = rentalById.get(r.id)
    if (!existingRental) {
      return false
    }
    const expectedQty = Math.max(1, r.quantity ?? existingRental.ApprovedRequestedQty ?? 1)
    if (existingRental.ApprovedRequestedQty !== expectedQty) {
      return false
    }
    if (r.vendorId && existingRental.vendorId && existingRental.vendorId !== r.vendorId) {
      return false
    }
  }

  return true
}

function getStockLinePhysicalCommitment(
  line: StockAllocationLine,
  dispatchBatches: DispatchBatchRecord[] | undefined,
): number {
  const activeBatches = (dispatchBatches ?? []).filter((b) => b.stage !== "Cancelled")
  const outboundBatchCommitted = activeBatches
    .filter((b) => b.direction === "outbound")
    .reduce((sum, b) => {
      const batchQty = b.items
        .filter(
          (it) =>
            it.kind !== "Custom Fabrication" &&
            (it.assetId === line.assetId || it.manifestLineId === line.assetId),
        )
        .reduce(
          (s, it) => s + Math.max(0, Number(it.actualQty) || 0, Number(it.plannedQty) || 0),
          0,
        )
      return sum + batchQty
    }, 0)
  const returnBatchCommitted = activeBatches
    .filter((b) => b.direction === "return")
    .reduce((sum, b) => {
      const batchQty = b.items
        .filter(
          (it) =>
            it.kind !== "Custom Fabrication" &&
            (it.assetId === line.assetId || it.manifestLineId === line.assetId),
        )
        .reduce(
          (s, it) =>
            s + Math.max(0, Number(it.returnActualQty) || 0, Number(it.returnPlannedQty) || 0),
          0,
        )
      return sum + batchQty
    }, 0)
  return Math.max(
    0,
    Number(line.loadedQty) || 0,
    Number(line.dispatchedQty) || 0,
    Number(line.returnedQty) || 0,
    outboundBatchCommitted,
    returnBatchCommitted,
  )
}

function hasFabricationOperationalCommitments(
  job: FabricationJob,
  dispatchBatches: DispatchBatchRecord[] | undefined,
): boolean {
  if (job.status !== "Unassigned") return true
  if ((Number(job.progressPercent) || 0) > 0) return true
  if ((Number(job.completedQty) || 0) > 0) return true
  if (job.releasedForLoading) return true
  if ((job.assignedCrewEmails?.length ?? 0) > 0) return true
  if ((job.assignedCrewAccountIds?.length ?? 0) > 0) return true
  if ((job.participantEmails?.length ?? 0) > 0) return true
  if ((job.participantAccountIds?.length ?? 0) > 0) return true
  if (job.productionWindow) return true
  if ((job.assignments?.length ?? 0) > 0) return true
  if ((job.schedules?.length ?? 0) > 0) return true
  if ((job.contributions?.length ?? 0) > 0) return true
  if ((job.groupProgressReports?.length ?? 0) > 0) return true
  if ((job.submissions?.length ?? 0) > 0) return true
  if ((job.correctionRequests?.length ?? 0) > 0) return true
  if ((job.linkedShiftPhotoIds?.length ?? 0) > 0) return true
  if (job.approval || job.verifiedAt || job.verifiedPhotoUrl) return true
  const hasBatchItem = (dispatchBatches ?? []).some(
    (b) =>
      b.stage !== "Cancelled" &&
      b.items.some(
        (it) =>
          it.kind === "Custom Fabrication" &&
          (it.manifestLineId === job.customItemId || it.itemCode === job.customItemId),
      ),
  )
  return hasBatchItem
}

function isRentalCommitted(rental: EventRentalRecord): boolean {
  return (
    rental.confirmationStatus !== "Pending Confirmation" ||
    Boolean(rental.bookingReference?.trim()) ||
    Boolean(rental.eLetter) ||
    Boolean(rental.supplierAcceptance) ||
    Boolean(rental.venueReceipt) ||
    Boolean(rental.supplierReturn)
  )
}

function getAuthoritativeOrderReservation(
  draft: OperationsStoreState,
  order: WarehouseOrderRequest,
  assetId: string,
): number | null {
  const inv = draft.inventory.find((i) => i.assetId === assetId)
  if (!inv) return null
  const otherOrdersAllocated = draft.orderRequests
    .filter((o) => !o.warehouseClosed && o.id !== order.id)
    .reduce((sum, o) => {
      const orderQty = o.stockLines
        .filter((l) => l.category !== "Custom Fabrication" && l.assetId === assetId)
        .reduce((s, l) => s + Math.max(0, Number(l.allocatedQty) || 0), 0)
      return sum + orderQty
    }, 0)
  return Math.max(0, inv.allocatedStock - otherOrdersAllocated)
}

function resolveDuplicateStockLineGroup(
  draft: OperationsStoreState,
  order: WarehouseOrderRequest,
  assetId: string,
  group: StockAllocationLine[],
): {
  mode: "single" | "split" | "duplicated"
  allocatedQty: number
  releasedForLoadQty: number
  loadedQty: number
  dispatchedQty: number
  returnedQty: number
  loadingVerified: boolean
  loadingCounted: boolean
  returnCounted: boolean
  committedQty: number
} {
  if (group.length === 1) {
    const line = group[0]
    return {
      mode: "single",
      allocatedQty: Math.max(0, Number(line.allocatedQty) || 0),
      releasedForLoadQty: Math.max(0, Number(line.releasedForLoadQty) || 0),
      loadedQty: Math.max(0, Number(line.loadedQty) || 0),
      dispatchedQty: Math.max(0, Number(line.dispatchedQty) || 0),
      returnedQty: Math.max(0, Number(line.returnedQty) || 0),
      loadingVerified: Boolean(line.loadingVerified),
      loadingCounted: Boolean(line.loadingCounted),
      returnCounted: Boolean(line.returnCounted),
      committedQty: getStockLinePhysicalCommitment(line, order.dispatchBatches),
    }
  }

  const actualReservation = getAuthoritativeOrderReservation(draft, order, assetId)
  if (actualReservation === null) {
    throw new Error(
      `Cannot reconcile duplicate inventory lines for "${group[0].name}" because inventory reservation ownership is ambiguous.`,
    )
  }

  const sumAllocated = group.reduce((s, l) => s + Math.max(0, Number(l.allocatedQty) || 0), 0)
  const maxAllocated = group.reduce((m, l) => Math.max(m, Number(l.allocatedQty) || 0), 0)
  const batchCommitted = getStockLinePhysicalCommitment(
    { ...group[0], loadedQty: 0, dispatchedQty: 0, returnedQty: 0 },
    order.dispatchBatches,
  )

  if (sumAllocated === actualReservation) {
    const loadedQty = group.reduce((s, l) => s + Math.max(0, Number(l.loadedQty) || 0), 0)
    const dispatchedQty = group.reduce((s, l) => s + Math.max(0, Number(l.dispatchedQty) || 0), 0)
    const returnedQty = group.reduce((s, l) => s + Math.max(0, Number(l.returnedQty) || 0), 0)
    const releasedForLoadQty = group.reduce(
      (s, l) => s + Math.max(0, Number(l.releasedForLoadQty) || 0),
      0,
    )
    return {
      mode: "split",
      allocatedQty: sumAllocated,
      releasedForLoadQty,
      loadedQty,
      dispatchedQty,
      returnedQty,
      loadingVerified: group.some((l) => l.loadingVerified),
      loadingCounted: group.some((l) => l.loadingCounted),
      returnCounted: group.some((l) => l.returnCounted),
      committedQty: Math.max(loadedQty, dispatchedQty, returnedQty, batchCommitted),
    }
  }

  const isCleanDuplicatedCopy =
    maxAllocated === actualReservation &&
    group.every(
      (l) =>
        Math.max(0, Number(l.allocatedQty) || 0) === maxAllocated ||
        Math.max(0, Number(l.allocatedQty) || 0) === 0,
    )
  if (isCleanDuplicatedCopy) {
    const isUntouchedCopy = (l: StockAllocationLine) =>
      (Number(l.loadedQty) || 0) === 0 &&
      !l.loadingCounted &&
      !l.loadingVerified &&
      (Number(l.dispatchedQty) || 0) === 0 &&
      (Number(l.returnedQty) || 0) === 0 &&
      !l.returnCounted

    const resolveConsistentCount = (
      fieldLabel: string,
      getter: (l: StockAllocationLine) => number,
      countedGetter?: (l: StockAllocationLine) => boolean,
    ): number => {
      const nonUntouched = group.filter((l) => !isUntouchedCopy(l))
      if (nonUntouched.length === 0) return 0
      const distinct = new Set(nonUntouched.map(getter))
      if (distinct.size > 1) {
        throw new Error(
          `Conflicting ${fieldLabel} (${Array.from(distinct).join(" vs ")}) found for duplicate "${group[0].name}".`,
        )
      }
      if (countedGetter) {
        const countedStates = new Set(nonUntouched.map(countedGetter))
        if (countedStates.size > 1) {
          throw new Error(
            `Conflicting ${fieldLabel} verification flags found for duplicate "${group[0].name}".`,
          )
        }
      }
      return getter(nonUntouched[0])
    }

    const loadedQty = resolveConsistentCount(
      "physical loading quantities",
      (l) => Math.max(0, Number(l.loadedQty) || 0),
      (l) => Boolean(l.loadingCounted),
    )
    const dispatchedQty = resolveConsistentCount(
      "dispatched quantities",
      (l) => Math.max(0, Number(l.dispatchedQty) || 0),
    )
    const returnedQty = resolveConsistentCount(
      "returned quantities",
      (l) => Math.max(0, Number(l.returnedQty) || 0),
      (l) => Boolean(l.returnCounted),
    )
    const nonUntouched = group.filter((l) => !isUntouchedCopy(l))
    const verifiedStates = new Set(nonUntouched.map((l) => Boolean(l.loadingVerified)))
    if (verifiedStates.size > 1) {
      throw new Error(
        `Conflicting loading verification flags found for duplicate "${group[0].name}".`,
      )
    }
    const releaseValues = new Set(
      group.map((l) => Math.max(0, Number(l.releasedForLoadQty) || 0)).filter((v) => v > 0),
    )
    if (releaseValues.size > 1) {
      throw new Error(
        `Conflicting released-for-loading quantities found for duplicate "${group[0].name}".`,
      )
    }
    const releasedForLoadQty = releaseValues.size === 1 ? Array.from(releaseValues)[0] : 0

    return {
      mode: "duplicated",
      allocatedQty: actualReservation,
      releasedForLoadQty,
      loadedQty,
      dispatchedQty,
      returnedQty,
      loadingVerified: nonUntouched.length > 0 ? Boolean(nonUntouched[0].loadingVerified) : false,
      loadingCounted: nonUntouched.length > 0 ? Boolean(nonUntouched[0].loadingCounted) : false,
      returnCounted: nonUntouched.length > 0 ? Boolean(nonUntouched[0].returnCounted) : false,
      committedQty: Math.max(loadedQty, dispatchedQty, returnedQty, batchCommitted),
    }
  }

  throw new Error(
    `Cannot reconcile duplicate inventory lines for "${group[0].name}" because inventory reservation ownership is ambiguous.`,
  )
}

function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return "null"
  if (typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(",")}}`
}

function mergeCompatibleRentalGroup(group: EventRentalRecord[]): EventRentalRecord {
  if (group.length === 1) return group[0]
  const committedGroup = group.filter(isRentalCommitted)
  const base: EventRentalRecord = { ...(committedGroup[0] ?? group[0]) }

  const mergeStringField = (
    label: string,
    key: "eventId" | "vendorId" | "vendorName" | "category" | "itemName" | "contact" | "notes" | "bookingReference",
  ) => {
    const nonEmpty = group
      .map((r) => (r[key] ?? "").trim())
      .filter((v) => v.length > 0)
    const distinct = new Set(nonEmpty)
    if (distinct.size > 1) {
      throw new Error(
        `Conflicting ${label} found in duplicate rental records for "${base.itemName || base.id}". Resolve duplicate bookings first.`,
      )
    }
    if (nonEmpty.length > 0) {
      base[key] = nonEmpty[0]
    }
  }

  mergeStringField("event ID", "eventId")
  mergeStringField("supplier ID", "vendorId")
  mergeStringField("supplier name", "vendorName")
  mergeStringField("supplier category", "category")
  mergeStringField("item name", "itemName")
  mergeStringField("contact information", "contact")
  mergeStringField("supplier instructions", "notes")
  mergeStringField("booking reference", "bookingReference")

  if (committedGroup.length > 1) {
    const statuses = new Set(committedGroup.map((r) => r.confirmationStatus))
    const qtys = new Set(committedGroup.map((r) => r.ApprovedRequestedQty))
    const directFlags = new Set(committedGroup.map((r) => Boolean(r.directToVenue)))
    if (statuses.size > 1 || qtys.size > 1 || directFlags.size > 1) {
      throw new Error(
        `Conflicting confirmed rental records found for "${base.itemName || base.id}". Resolve duplicate bookings first.`,
      )
    }
  } else if (committedGroup.length === 0) {
    const qtys = new Set(group.map((r) => r.ApprovedRequestedQty))
    const directFlags = new Set(group.map((r) => Boolean(r.directToVenue)))
    if (qtys.size > 1 || directFlags.size > 1) {
      throw new Error(
        `Conflicting duplicate rental quantities or delivery settings found for "${base.itemName || base.id}".`,
      )
    }
  }

  const mergeEvidenceField = <
    K extends "eLetter" | "supplierAcceptance" | "venueReceipt" | "supplierReturn",
  >(
    label: string,
    key: K,
  ) => {
    const present = group.map((r) => r[key]).filter((v): v is NonNullable<EventRentalRecord[K]> => Boolean(v))
    if (present.length === 0) return
    const distinct = new Set(present.map((v) => canonicalStringify(v)))
    if (distinct.size > 1) {
      throw new Error(
        `Conflicting ${label} found in duplicate rental records for "${base.itemName || base.id}". Resolve duplicate bookings first.`,
      )
    }
    base[key] = present[0]
  }

  mergeEvidenceField("electronic letter", "eLetter")
  mergeEvidenceField("supplier acceptance", "supplierAcceptance")
  mergeEvidenceField("venue receipt", "venueReceipt")
  mergeEvidenceField("supplier return", "supplierReturn")

  return base
}

function validateWarehouseRevisionPreflight(
  draft: OperationsStoreState,
  project: Project,
  brief: Brief,
  existingOrder: WarehouseOrderRequest | undefined,
): void {
  // 1. Validate inventory asset references and uniqueness
  const seenAssets = new Set<string>()
  for (const req of brief.requirements) {
    if (!req.assetId || seenAssets.has(req.assetId)) {
      throw new Error("Duplicate or invalid asset requirement found. Review the event requirements.")
    }
    seenAssets.add(req.assetId)
    if (!Number.isFinite(req.quantity) || req.quantity <= 0) {
      throw new Error(`Invalid quantity for asset ${req.assetId}. Review the event requirements.`)
    }
    const cat = catalogAssets.find((a) => a.id === req.assetId)
    const inv = draft.inventory.find((i) => i.assetId === req.assetId)
    const existingLine = existingOrder?.stockLines.find((s) => s.assetId === req.assetId)
    if (!cat && !inv && !existingLine) {
      throw new Error("An approved asset could not be found. Review the event requirements.")
    }
  }

  // 2. Validate custom item uniqueness
  const incomingCustomItems = brief.customItems ?? []
  const incomingCustomIds = new Set<string>()
  for (const ci of incomingCustomItems) {
    if (!ci.id || incomingCustomIds.has(ci.id)) {
      throw new Error("Duplicate or invalid custom fabrication requirement found.")
    }
    incomingCustomIds.add(ci.id)
  }

  // 3. Validate rental uniqueness
  const incomingRentals = brief.rentals ?? []
  const incomingRentalIds = new Set<string>()
  for (const r of incomingRentals) {
    if (!r.id || incomingRentalIds.has(r.id)) {
      throw new Error("Duplicate or invalid rental requirement found.")
    }
    incomingRentalIds.add(r.id)
  }

  if (!existingOrder) return

  // 4. Validate departure & physical inventory commitments (aggregating any duplicate stock lines)
  const canReviseAllocations = canUpdateManifestBeforeDeparture(existingOrder)
  const linesByAsset = new Map<string, StockAllocationLine[]>()
  for (const line of existingOrder.stockLines) {
    if (line.category === "Custom Fabrication") continue
    const list = linesByAsset.get(line.assetId)
    if (list) list.push(line)
    else linesByAsset.set(line.assetId, [line])
  }
  const hasDuplicateStockLines = Array.from(linesByAsset.values()).some((list) => list.length > 1)

  if (!canReviseAllocations) {
    if (
      normalizeSyncText(existingOrder.venue) !== normalizeSyncText(brief.venue) ||
      !areVenueLocationsEqual(existingOrder.venueLocation, brief.venueLocation) ||
      !areSyncDatesEqual(existingOrder.startDateTime, brief.start) ||
      !areSyncDatesEqual(existingOrder.endDateTime, brief.end)
    ) {
      throw new Error(
        `Cannot reconcile venue, location, or schedule changes for revision ${project.revision} after Warehouse dispatch has departed.`,
      )
    }
    if (hasDuplicateStockLines) {
      throw new Error(
        `Cannot reconcile duplicate inventory lines for revision ${project.revision} after Warehouse dispatch has departed.`,
      )
    }
    const existingManifestLines = existingOrder.stockLines.filter(
      (line) => line.category !== "Custom Fabrication",
    )
    const manifestDiffers =
      existingManifestLines.length !== brief.requirements.length ||
      brief.requirements.some((req) => {
        const line = existingManifestLines.find((l) => l.assetId === req.assetId)
        return !line || line.approvedRequestedQty !== req.quantity
      })
    if (manifestDiffers) {
      throw new Error(
        `Cannot reconcile manifest quantity changes for revision ${project.revision} after Warehouse dispatch has departed.`,
      )
    }
  } else {
    const reqQtyByAsset = new Map(brief.requirements.map((r) => [r.assetId, r.quantity] as const))
    for (const [assetId, group] of linesByAsset.entries()) {
      const resolved = resolveDuplicateStockLineGroup(draft, existingOrder, assetId, group)
      const nextQty = reqQtyByAsset.get(assetId)
      const displayName = group[0].name
      const displayUnit = group[0].unit || "item"
      if (resolved.committedQty > 0) {
        if (nextQty === undefined) {
          throw new Error(
            `Cannot remove "${displayName}" because ${resolved.committedQty} ${displayUnit}(s) already have physical Warehouse commitments.`,
          )
        }
        if (nextQty < resolved.committedQty) {
          throw new Error(
            `Cannot reduce the quantity of "${displayName}" below the ${resolved.committedQty} items already loaded.`,
          )
        }
      }
      const targetRequested = nextQty ?? 0
      if (targetRequested < resolved.allocatedQty) {
        const inv = draft.inventory.find((i) => i.assetId === assetId)
        const releaseQty = resolved.allocatedQty - targetRequested
        if (inv && inv.allocatedStock < releaseQty) {
          throw new Error(
            `Cannot reconcile inventory lines for "${displayName}" because inventory allocation records are inconsistent.`,
          )
        }
      }
    }
  }

  // 5. Validate custom fabrication uniqueness & commitments before any mutation
  const seenExistingSpecIds = new Set<string>()
  for (const spec of existingOrder.customSpecs ?? []) {
    if (seenExistingSpecIds.has(spec.id)) {
      throw new Error(
        `Duplicate custom specification found for "${spec.name}". Resolve duplicate specifications before reconciling.`,
      )
    }
    seenExistingSpecIds.add(spec.id)
  }

  const existingJobs = draft.fabricationJobs.filter((j) => j.eventId === project.id)
  const seenJobIds = new Set<string>()
  const jobsByCustomId = new Map<string, FabricationJob[]>()
  for (const job of existingJobs) {
    if (seenJobIds.has(job.id)) {
      throw new Error(
        `Duplicate fabrication job ID "${job.id}" found. Resolve duplicate production jobs before reconciling.`,
      )
    }
    seenJobIds.add(job.id)
    const list = jobsByCustomId.get(job.customItemId)
    if (list) list.push(job)
    else jobsByCustomId.set(job.customItemId, [job])
  }
  for (const [, group] of jobsByCustomId.entries()) {
    if (group.length > 1) {
      throw new Error(
        `Duplicate fabrication jobs found for custom asset "${group[0].spec.name}". Resolve duplicate production jobs before reconciling.`,
      )
    }
  }

  for (const job of existingJobs) {
    const incomingSpec = incomingCustomItems.find((ci) => ci.id === job.customItemId)
    if (!incomingSpec) {
      if (hasFabricationOperationalCommitments(job, existingOrder.dispatchBatches)) {
        throw new Error(
          `Cannot remove custom asset "${job.spec.name}" while production is in progress.`,
        )
      }
    } else {
      const nextQty = Math.max(1, incomingSpec.quantity || 1)
      const approvedQty =
        job.approval || job.verifiedAt || job.status === "Ready to Load"
          ? Number(job.spec.requestedQty) || 0
          : 0
      const committedOutput = Math.max(0, Number(job.completedQty) || 0, approvedQty)
      if (nextQty < committedOutput) {
        throw new Error(
          `Cannot reduce quantity of custom asset "${job.spec.name}" below the ${committedOutput} unit(s) already completed or approved.`,
        )
      }
    }
  }

  // 6. Validate confirmed rental commitments & descriptive compatibility across duplicates
  const rentalsById = new Map<string, EventRentalRecord[]>()
  for (const prev of existingOrder.rentals) {
    const list = rentalsById.get(prev.id)
    if (list) list.push(prev)
    else rentalsById.set(prev.id, [prev])
  }
  for (const [rentalId, group] of rentalsById.entries()) {
    const merged = mergeCompatibleRentalGroup(group)
    if (!isRentalCommitted(merged)) continue
    const incoming = incomingRentals.find((r) => r.id === rentalId)
    if (!incoming) {
      throw new Error("Cannot remove a confirmed rental. Resolve the supplier booking first.")
    }
    if (incoming.vendorId && merged.vendorId && incoming.vendorId !== merged.vendorId) {
      throw new Error(
        `Cannot change supplier for confirmed rental "${merged.itemName}" without resolving the existing booking.`,
      )
    }
    const nextQty = Math.max(1, incoming.quantity ?? merged.ApprovedRequestedQty ?? 1)
    const minCommittedQty = Math.max(
      merged.ApprovedRequestedQty || 0,
      merged.venueReceipt?.deliveredQty ?? 0,
    )
    if (nextQty < minCommittedQty) {
      throw new Error(
        `Cannot reduce quantity for confirmed rental "${merged.itemName}" below ${minCommittedQty}.`,
      )
    }
  }
}

/**
 * D01 & D02 & Scenario 9:
 * Publishes an approved Event Manager pitch to Warehouse -> Order Requests.
 * Strictly idempotent by `project.id` (`eventId`): repeating or retrying client approval
 * resolves to the same Order Request without duplicating allocations or fabrication jobs.
 * Reconciles outdated revisions safely while preserving Warehouse-owned operational data.
 */
export async function publishApprovedEventToWarehouse(
  project: Project,
  actor: { accountId?: number | string | null; name: string; email: string },
  briefOverride?: Brief,
): Promise<WarehouseOrderRequest> {
  if (project.status === "cancelled") {
    throw new Error("Cancelled events cannot be published to Warehouse.")
  }
  if (project.status !== "approved") {
    throw new Error("Only approved events can be published to Warehouse.")
  }
  if (!isValidRevisionNumber(project.revision)) {
    throw new Error("Approved event revision is invalid.")
  }

  const brief = briefOverride ?? project.brief
  const result = await mutateOperationsStoreCoordinated((draft) => {
    const existingOrder = draft.orderRequests.find((o) => o.eventId === project.id)
    const relation = compareWarehouseOrderRevision(project.revision, existingOrder)

    const customSpecs: CustomFabricationSpec[] = (brief.customItems ?? []).map((ci) => ({
      id: ci.id,
      name: ci.name,
      requestedQty: Math.max(1, ci.quantity || 1),
      dimensions: ci.dimensions || "Not specified",
      ...(ci.heightCm !== undefined ? { heightCm: ci.heightCm } : {}),
      ...(ci.widthCm !== undefined ? { widthCm: ci.widthCm } : {}),
      ...(ci.depthCm !== undefined ? { depthCm: ci.depthCm } : {}),
      materials: ci.materials || "Specified per mood board",
      colors: ci.colors || "Event palette",
      finish: ci.finish || "Matte protective finish",
      buildInstructions: ci.instructions || "Follow Event Manager asset plan specifications.",
      referenceImages:
        ci.referenceImages && ci.referenceImages.length > 0
          ? ci.referenceImages
          : ["/event-manager-images/planning.jpg"],
    }))

    const mapRentals = (prevRentals: EventRentalRecord[]): EventRentalRecord[] => {
      return (brief.rentals ?? []).map((r) => {
        const vendor = rentalVendors.find((v) => v.id === r.vendorId)
        const matches = prevRentals.filter((pr) => pr.id === r.id)
        const prev = matches.length > 0 ? mergeCompatibleRentalGroup(matches) : undefined
        const committed = prev ? isRentalCommitted(prev) : false
        const incomingNotes = (r.note || r.notes || "").trim()
        const incomingItemName = (r.itemName?.trim() || r.note?.trim() || r.snapshot?.itemName || "").trim()
        return {
          id: r.id,
          eventId: project.id,
          vendorId: (committed ? prev?.vendorId : r.vendorId) ?? r.vendorId ?? prev?.vendorId ?? "sample-equipment",
          vendorName:
            (committed ? prev?.vendorName?.trim() : "") ||
            vendor?.company ||
            r.vendorName ||
            r.snapshot?.vendorCompany ||
            prev?.vendorName ||
            r.name ||
            "External Rental Supplier",
          category:
            (committed ? prev?.category?.trim() : "") ||
            vendor?.supplierType ||
            r.supplierType ||
            r.snapshot?.supplierType ||
            prev?.category ||
            "Equipment rental supplier",
          itemName:
            (committed ? prev?.itemName?.trim() : "") ||
            incomingItemName ||
            prev?.itemName ||
            vendor?.supplierType ||
            "Event Rental Package",
          contact:
            (committed ? prev?.contact?.trim() : "") ||
            r.contact?.trim() ||
            prev?.contact ||
            "ops@supplier-partner.ph",
          ApprovedRequestedQty: Math.max(1, r.quantity ?? prev?.ApprovedRequestedQty ?? 1),
          directToVenue: (committed ? prev?.directToVenue : r.directToVenue) ?? r.directToVenue ?? prev?.directToVenue ?? true,
          notes:
            (committed ? prev?.notes?.trim() : "") ||
            incomingNotes ||
            prev?.notes ||
            "",
          bookingReference: prev?.bookingReference ?? r.bookingReference ?? "",
          confirmationStatus: prev?.confirmationStatus ?? r.confirmationStatus ?? "Pending Confirmation",
          eLetter: prev?.eLetter,
          supplierAcceptance: prev?.supplierAcceptance,
          venueReceipt: prev?.venueReceipt,
          supplierReturn: prev?.supplierReturn,
        }
      })
    }

    if (existingOrder) {
      if (
        relation === "matches" &&
        isWarehouseOrderSynchronizedWithProject(existingOrder, project, draft.fabricationJobs)
      ) {
        return existingOrder
      }
      if (relation === "warehouse_newer") {
        throw new Error(
          `Warehouse order ${existingOrder.id} already has newer revision ${existingOrder.revisionAtApproval} (cannot overwrite with revision ${project.revision}).`,
        )
      }
      if (existingOrder.warehouseClosed) {
        throw new Error(
          `Cannot reconcile revision ${project.revision} because Warehouse accountability for ${existingOrder.id} is already closed.`,
        )
      }
    }

    validateWarehouseRevisionPreflight(draft, project, brief, existingOrder)

    if (existingOrder) {
      const canReviseAllocations = canUpdateManifestBeforeDeparture(existingOrder)
      const requestedAssets = new Set(brief.requirements.map((req) => req.assetId))

      // Idempotent update on retry/re-approval (Scenario 9)
      existingOrder.projectId = existingOrder.projectId ?? project.id
      existingOrder.moodBoardId = existingOrder.moodBoardId ?? `pitch:${project.id}`
      existingOrder.eventTitle = brief.title
      existingOrder.clientName = brief.client
      existingOrder.clientEmail = brief.clientEmail
      existingOrder.venue = brief.venue
      existingOrder.venueLocation = brief.venueLocation ?? existingOrder.venueLocation
      existingOrder.startDateTime = brief.start
      existingOrder.endDateTime = brief.end
      existingOrder.theme = brief.theme
      existingOrder.pax = brief.pax
      existingOrder.approvalNote = project.approvalNote || existingOrder.approvalNote
      existingOrder.approvedByAccountId = resolveOpsAccountId(actor) ?? existingOrder.approvedByAccountId
      existingOrder.approvedByName = actor.name || existingOrder.approvedByName
      existingOrder.approvedByEmail = actor.email || existingOrder.approvedByEmail
      existingOrder.approvedAt = project.approvedAt || existingOrder.approvedAt
      existingOrder.revisionAtApproval = project.revision
      existingOrder.moodBoardNotes = brief.notes || existingOrder.moodBoardNotes
      existingOrder.moodBoardPages = brief.boardPages?.map((p) => ({ ...p })) || existingOrder.moodBoardPages
      existingOrder.moodBoardPins = brief.pins?.map((p) => ({ ...p })) || existingOrder.moodBoardPins
      existingOrder.eventContributions = existingOrder.eventContributions ?? []
      existingOrder.customSpecs = customSpecs
      existingOrder.rentals = mapRentals(existingOrder.rentals)

      // Consolidate any duplicate inventory lines per assetId using authoritative reservation checks
      if (canReviseAllocations) {
        const grouped = new Map<string, StockAllocationLine[]>()
        const customManifestLines: StockAllocationLine[] = []
        for (const line of existingOrder.stockLines) {
          if (line.category === "Custom Fabrication") {
            customManifestLines.push(line)
            continue
          }
          const list = grouped.get(line.assetId)
          if (list) list.push(line)
          else grouped.set(line.assetId, [line])
        }
        const consolidatedLines: StockAllocationLine[] = []
        for (const [assetId, group] of grouped.entries()) {
          const resolved = resolveDuplicateStockLineGroup(draft, existingOrder, assetId, group)
          consolidatedLines.push({
            ...group[0],
            allocatedQty: resolved.allocatedQty,
            releasedForLoadQty: resolved.releasedForLoadQty,
            loadedQty: resolved.loadedQty,
            dispatchedQty: resolved.dispatchedQty,
            returnedQty: resolved.returnedQty,
            loadingVerified: resolved.loadingVerified,
            loadingCounted: resolved.loadingCounted,
            returnCounted: resolved.returnCounted,
          })
        }
        existingOrder.stockLines = [...customManifestLines, ...consolidatedLines]
      }

      // Keep the quantities used by an already departed or closed event intact.
      // Before departure, reopening/retrying updates requested counts while preserving recorded loading counts.
      for (const req of canReviseAllocations ? brief.requirements : []) {
        const cat = catalogAssets.find((a) => a.id === req.assetId)
        const inv = draft.inventory.find((i) => i.assetId === req.assetId)
        const existingLine = existingOrder.stockLines.find((s) => s.assetId === req.assetId)
        if (existingLine) {
          existingLine.approvedRequestedQty = req.quantity
        } else {
          existingOrder.stockLines.push({
            assetId: req.assetId,
            assetCode: inv?.assetCode ?? `AST-${req.assetId.slice(-4).toUpperCase()}`,
            name: cat?.name ?? inv?.name ?? req.assetId,
            category: cat?.category ?? inv?.category ?? "Decor",
            image: cat?.image ?? inv?.image ?? "/event-manager-images/planning.jpg",
            unit: cat?.unit ?? inv?.unit ?? "piece",
            approvedRequestedQty: req.quantity,
            allocatedQty: 0,
            deficitQty: 0,
            releasedForLoadQty: 0,
            loadedQty: 0,
            loadingVerified: false,
            returnedQty: 0,
          })
        }
      }
      if (canReviseAllocations) {
        for (const line of existingOrder.stockLines) {
          if (line.category === "Custom Fabrication" || requestedAssets.has(line.assetId)) continue
          line.approvedRequestedQty = 0
          reserveApprovedStock(draft, existingOrder, line)
        }
        existingOrder.stockLines = existingOrder.stockLines.filter((line) =>
          line.category === "Custom Fabrication" || requestedAssets.has(line.assetId),
        )
        for (const line of existingOrder.stockLines) {
          if (line.category !== "Custom Fabrication") reserveApprovedStock(draft, existingOrder, line)
        }
        autoReleaseApprovedOrderManifest(
          draft,
          existingOrder,
          actor.name || "Event Manager Approval",
        )
      }

      // Remove only uncommitted fabrication jobs whose custom item was removed (active/committed removals were blocked in preflight)
      const incomingCustomIds = new Set(customSpecs.map((s) => s.id))
      draft.fabricationJobs = draft.fabricationJobs.filter(
        (j) => j.eventId !== project.id || incomingCustomIds.has(j.customItemId),
      )

      // Sync custom fabrication jobs without duplicating
      for (const spec of customSpecs) {
        const existingJob = draft.fabricationJobs.find(
          (j) => j.eventId === project.id && j.customItemId === spec.id,
        )
        if (existingJob) {
          existingJob.spec = spec
          existingJob.eventTitle = brief.title
        } else {
          draft.fabricationJobs.push({
            id: `fab-${project.id.slice(-5)}-${spec.id.slice(-4)}`,
            eventId: project.id,
            eventTitle: brief.title,
            customItemId: spec.id,
            spec,
            status: "Unassigned",
            assignedCrewEmails: [],
            progressPercent: 0,
            completedQty: 0,
            materialsVerified: true,
            linkedShiftPhotoIds: [],
            releasedForLoading: false,
            updatedAt: new Date().toISOString(),
            assignmentMode: "group",
            inheritedLeadEmail: existingOrder.teamLeadEmail,
            inheritedLeadName: existingOrder.teamLeadName,
            productionLeadEmail: existingOrder.teamLeadEmail,
            productionLeadName: existingOrder.teamLeadName,
            estimateBasis: spec.estimateBasis ?? "per-unit",
            estimatedHoursPerUnitOrSet: spec.estimatedHoursPerUnitOrSet,
            participantEmails: [],
            assignments: [],
            schedules: [],
            contributions: [],
            groupProgressReports: [],
            submissions: [],
            correctionRequests: [],
            migrationReviewFlags: [],
            migrationResolutionHistory: [],
          })
        }
      }

      if (!isWarehouseOrderSynchronizedWithProject(existingOrder, project, draft.fabricationJobs)) {
        throw new Error("Warehouse draft failed final synchronization verification before persistence.")
      }

      void v51ContractApis.publishOrderRequest({
        eventId: project.id,
        eventTitle: brief.title,
        venue: brief.venue,
        startDateTime: brief.start,
        endDateTime: brief.end,
        stockItems: brief.requirements,
        customSpecs,
        rentals: existingOrder.rentals,
      })

      return existingOrder
    }

    // Create new single authoritative WarehouseOrderRequest for this eventId
    const stockLines: StockAllocationLine[] = brief.requirements.map((req) => {
      const cat = catalogAssets.find((a) => a.id === req.assetId)
      const inv = draft.inventory.find((i) => i.assetId === req.assetId)
      return {
        assetId: req.assetId,
        assetCode: inv?.assetCode ?? `AST-${req.assetId.slice(-4).toUpperCase()}`,
        name: cat?.name ?? inv?.name ?? req.assetId,
        category: cat?.category ?? inv?.category ?? "Decor",
        image: cat?.image ?? inv?.image ?? "/event-manager-images/planning.jpg",
        unit: cat?.unit ?? inv?.unit ?? "piece",
        approvedRequestedQty: req.quantity,
        allocatedQty: 0,
        deficitQty: 0,
        releasedForLoadQty: 0,
        loadedQty: 0,
        loadingVerified: false,
        returnedQty: 0,
      }
    })

    const rentals = mapRentals([])
    const orderNumber = String(draft.orderRequests.length + 101).padStart(4, "0")
    const newOrder: WarehouseOrderRequest = {
      id: `ORD-2026-${orderNumber}`,
      eventId: project.id,
      projectId: project.id,
      moodBoardId: `pitch:${project.id}`,
      eventTitle: brief.title,
      clientName: brief.client,
      clientEmail: brief.clientEmail,
      venue: brief.venue,
      venueLocation: brief.venueLocation,
      startDateTime: brief.start,
      endDateTime: brief.end,
      theme: brief.theme,
      pax: brief.pax,
      approvalNote: project.approvalNote || "Approved by client for event fulfillment.",
      approvedByAccountId: resolveOpsAccountId(actor),
      approvedByName: actor.name,
      approvedByEmail: actor.email,
      approvedAt: project.approvedAt || new Date().toISOString(),
      revisionAtApproval: project.revision,
      stockLines,
      customSpecs,
      rentals,
      eventRoster: [],
      crewAssignments: [],
      eventAssignments: [],
      eventSchedules: [],
      eventContributions: [],
      teamLeadHistory: [],
      manifestPrepared: false,
      warehouseClosed: false,
      moodBoardNotes: brief.notes,
      moodBoardPages: brief.boardPages?.map((p) => ({ ...p })),
      moodBoardPins: brief.pins?.map((p) => ({ ...p })),
      migrationReviewFlags: [],
      migrationResolutionHistory: [],
    }

    draft.orderRequests.unshift(newOrder)
    for (const line of stockLines) {
      if (line.category !== "Custom Fabrication") reserveApprovedStock(draft, newOrder, line)
    }
    autoReleaseApprovedOrderManifest(
      draft,
      newOrder,
      actor.name || "Event Manager Approval",
      newOrder.approvedAt,
    )

    // Create linked production jobs for any custom items (start Unassigned without auto demo crew)
    for (const spec of customSpecs) {
      draft.fabricationJobs.unshift({
        id: `fab-${project.id.slice(-5)}-${spec.id.slice(-4)}`,
        eventId: project.id,
        eventTitle: brief.title,
        customItemId: spec.id,
        spec,
        status: "Unassigned",
        assignedCrewEmails: [],
        progressPercent: 0,
        completedQty: 0,
        materialsVerified: true,
        linkedShiftPhotoIds: [],
        releasedForLoading: false,
        updatedAt: new Date().toISOString(),
        assignmentMode: "group",
        estimateBasis: spec.estimateBasis ?? "per-unit",
        estimatedHoursPerUnitOrSet: spec.estimatedHoursPerUnitOrSet,
        participantEmails: [],
        assignments: [],
        schedules: [],
        contributions: [],
        groupProgressReports: [],
        submissions: [],
        correctionRequests: [],
        migrationReviewFlags: [],
        migrationResolutionHistory: [],
      })
    }

    void oldSystemApis.events.createBulkReservations(
      project.id,
      brief.requirements.map((r) => ({ assetId: r.assetId, quantityRequested: r.quantity })),
    )
    void v51ContractApis.publishOrderRequest({
      eventId: project.id,
      eventTitle: brief.title,
      venue: brief.venue,
      startDateTime: brief.start,
      endDateTime: brief.end,
      stockItems: brief.requirements,
      customSpecs,
      rentals,
    })

    return newOrder
  }, {
    rollbackOnStorageFailure: true,
    policy: operationPolicy("fulfillment:handoff", "event", "publish approved event to warehouse", actor),
  })

  if (
    !result ||
    (typeof result === "object" && "ok" in result && (result as { ok: unknown }).ok === false)
  ) {
    const errMsg =
      result && typeof result === "object" && "error" in result && typeof (result as { error?: unknown }).error === "string"
        ? (result as { error: string }).error
        : "Unable to publish approved event to Warehouse."
    throw new Error(errMsg)
  }

  return result
}

export function getStockLinesPendingRelease(order: WarehouseOrderRequest) {
  return order.stockLines.filter((line) =>
    line.category !== "Custom Fabrication" &&
    (line.allocatedQty > line.releasedForLoadQty ||
      (!line.requiresWarehouseRelease && !order.manifestPrepared && line.approvedRequestedQty > 0)),
  )
}

export async function prepareStockManifest(
  actor: OpsActor,
  eventId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (actor.role !== "Warehouse Operations Manager") {
    return { ok: false, error: "Only Warehouse can release stock for loading." }
  }
  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((item) => item.eventId === eventId)
    if (!order || order.warehouseClosed || order.outboundDeparture ||
      order.dispatchBatches?.some((batch) => batch.departedAt)) {
      return { ok: false, error: "This event can no longer release stock for loading." }
    }
    const pending = getStockLinesPendingRelease(order)
    if (pending.length === 0) return { ok: true }
    for (const line of pending) {
      // Older approved orders may still be awaiting their first allocation.
      if (!line.requiresWarehouseRelease && !order.manifestPrepared && line.releasedForLoadQty === 0) {
        reserveApprovedStock(draft, order, line)
      }
      line.releasedForLoadQty = line.allocatedQty
    }
    if (order.loadingChecklist) {
      archiveAndInvalidateLoadingChecklist(
        order,
        "Loading checklist invalidated by stock manifest release.",
      )
    }
    order.manifestPrepared = true
    order.manifestPreparedAt = new Date().toISOString()
    order.manifestPreparedBy = actor.name
    return { ok: true }
  }, { policy: operationPolicy("fulfillment:warehouse", "warehouse", "prepare stock manifest", actor) })
}

export type EventCancellationEvaluation = {
  canCancel: boolean
  reason?: string
  orderId?: string
  reservationsToRelease: { assetId: string; name: string; allocatedQty: number }[]
}

/**
 * Evaluates whether an approved event can be safely cancelled before any loading,
 * dispatch, return, fabrication, or incident activity begins.
 * Received acquisitions (including unresolved receipt reconciliation) do not block cancellation.
 */
export function evaluateApprovedEventCancellation(
  state: OperationsStoreState,
  eventId: string,
): EventCancellationEvaluation {
  const order = state.orderRequests.find(
    (o) => o.eventId === eventId || o.projectId === eventId,
  )
  if (!order) {
    return { canCancel: true, reservationsToRelease: [] }
  }

  if (order.warehouseClosed) {
    return {
      canCancel: false,
      orderId: order.id,
      reservationsToRelease: [],
      reason: "Warehouse event accountability is already closed.",
    }
  }
  if (order.outboundDeparture || order.venueArrival || order.warehouseArrival) {
    return {
      canCancel: false,
      orderId: order.id,
      reservationsToRelease: [],
      reason: "Dispatch or return checkpoint activity has already begun for this event.",
    }
  }
  const activeBatches = (order.dispatchBatches ?? []).filter(
    (b) =>
      b.departedAt ||
      b.stage === "Loaded" ||
      b.stage === "In Transit" ||
      b.stage === "Delivered" ||
      b.stage === "Returned",
  )
  if (activeBatches.length > 0) {
    return {
      canCancel: false,
      orderId: order.id,
      reservationsToRelease: [],
      reason: "One or more dispatch batches have already been loaded, dispatched, or returned.",
    }
  }
  if (order.stockLines.some((s) => s.loadedQty > 0 || Boolean(s.returnCounted))) {
    return {
      canCancel: false,
      orderId: order.id,
      reservationsToRelease: [],
      reason: "Physical manifest loading or return counts have already been recorded.",
    }
  }
  const eventJobs = state.fabricationJobs.filter((j) => j.eventId === order.eventId)
  if (
    eventJobs.some(
      (j) =>
        j.status !== "Unassigned" ||
        j.progressPercent > 0 ||
        j.completedQty > 0 ||
        (j.submissions?.length ?? 0) > 0 ||
        Boolean(j.releasedForLoading),
    )
  ) {
    return {
      canCancel: false,
      orderId: order.id,
      reservationsToRelease: [],
      reason: "Custom fabrication work, submissions, or loading release already exist for this event.",
    }
  }
  if (state.incidentReports.some((r) => r.eventId === order.eventId)) {
    return {
      canCancel: false,
      orderId: order.id,
      reservationsToRelease: [],
      reason: "Field damage or missing-item reports exist for this event.",
    }
  }

  const reservationsToRelease = order.stockLines
    .filter((s) => s.allocatedQty > 0)
    .map((s) => ({
      assetId: s.assetId,
      name: s.name,
      allocatedQty: s.allocatedQty,
    }))

  return {
    canCancel: true,
    orderId: order.id,
    reservationsToRelease,
  }
}

/**
 * Idempotently cancels an approved event in Warehouse:
 * releases only this event's unused stock reservations (preserving totalStock),
 * removes the linked order and unstarted fabrication/deficit records,
 * preserves linked acquisitions, receipt history, and any unresolved reconciliation,
 * and records an audit entry so retries cannot release stock twice.
 */
export async function cancelApprovedEventInWarehouse(
  eventId: string,
  actor: { accountId?: number | string | null; name: string; email: string },
  reason: string,
): Promise<{ ok: true; alreadyCancelled: boolean; releasedUnits: number } | { ok: false; error: string }> {
  const cleanReason = reason.trim()
  if (!cleanReason) {
    return { ok: false, error: "Cancellation reason is required." }
  }

  return mutateOperationsStoreCoordinated((draft) => {
    const orderIdx = draft.orderRequests.findIndex(
      (o) => o.eventId === eventId || o.projectId === eventId,
    )
    const alreadyAudited = (draft.cancelledEvents ?? []).some((c) => c.eventId === eventId)
    if (orderIdx < 0 && alreadyAudited) {
      return { ok: true, alreadyCancelled: true, releasedUnits: 0 }
    }

    const evalRes = evaluateApprovedEventCancellation(draft, eventId)
    if (!evalRes.canCancel) {
      return { ok: false, error: evalRes.reason || "Event cannot be cancelled." }
    }

    const order = orderIdx >= 0 ? draft.orderRequests[orderIdx] : undefined
    let releasedUnits = 0

    if (order) {
      for (const line of order.stockLines) {
        if (line.allocatedQty > 0) {
          const inv = draft.inventory.find((i) => i.assetId === line.assetId)
          if (inv) {
            inv.allocatedStock = Math.max(0, inv.allocatedStock - line.allocatedQty)
            inv.availableStock = Math.max(
              0,
              inv.totalStock -
              inv.allocatedStock -
              inv.dispatchedStock -
              inv.damagedCount -
              inv.missingCount,
            )
          }
          releasedUnits += line.allocatedQty
        }
      }

      const targetEventId = order.eventId
      draft.orderRequests.splice(orderIdx, 1)
      draft.fabricationJobs = draft.fabricationJobs.filter((j) => j.eventId !== targetEventId)
      draft.deficitQueue = draft.deficitQueue.filter((d) => d.eventId !== targetEventId)
    }

    draft.cancelledEvents = [
      ...(draft.cancelledEvents ?? []),
      {
        eventId,
        orderId: order?.id,
        eventTitle: order?.eventTitle ?? eventId,
        cancelledAt: new Date().toISOString(),
        cancelledByAccountId: resolveOpsAccountId(actor),
        cancelledByName: actor.name,
        cancelledByEmail: actor.email.toLowerCase(),
        reason: cleanReason,
        releasedReservations: evalRes.reservationsToRelease,
      },
    ]

    return { ok: true, alreadyCancelled: false, releasedUnits }
  }, { policy: operationPolicy("fulfillment:handoff", "event", "cancel approved event in warehouse", actor) })
}
