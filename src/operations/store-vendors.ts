import {
  rentalVendors,
  type RentalCatalogVendor,
} from "../features/event-manager/rentals/rental-catalog"
import {
  operationPolicy,
  reconciliationPolicy,
  isOperationsStorageCorrupted,
  mutateOperationsStoreCoordinated,
  readAuthoritativeOperationsStore,
  readOperationsStore,
  type OpsActor,
} from "./store-core"
import { withOperationsAndAuthLocks, type StorageLockContext } from "./storage-coordination"
import { getStorageErrorMessage, verifiedStorageSetItem } from "./storage-errors"
import { recordWorkflowAuditCoordinated } from "../auth/crossRoleAudit"
import { getState as getAuthState, readAuthoritativeAuthState } from "../auth/store"
import type {
  OperationsStoreState,
  VendorRecord,
  VendorStatus,
  VendorType,
} from "./types"

export const RENTAL_CATEGORIES = [
  "Audio & Sound",
  "Audiovisual",
  "Lighting & SFX",
  "Equipment Rental",
  "Furniture & Decor",
  "Production Support",
] as const

const SEED_VENDOR_DETAILS: Record<
  string,
  {
    contactPerson: string
    category: string
    specialty: string
    email: string
    phone: string
    location: string
    leadTime: string
  }
> = {
  "sample-audio": {
    contactPerson: "Marco Santos",
    category: "Audio & Sound",
    specialty: "Audio supplier — live sound systems, mics, and mixers",
    email: "dispatch@dalisaysound.ph",
    phone: "+63 917 555 0101",
    location: "Makati",
    leadTime: "24h",
  },
  "sample-av": {
    contactPerson: "Elena Reyes",
    category: "Audiovisual",
    specialty: "AV supplier — LED walls, projection, and media playback",
    email: "bookings@hirayaav.ph",
    phone: "+63 917 555 0102",
    location: "Taguig",
    leadTime: "48h",
  },
  "sample-lighting": {
    contactPerson: "Carlos Mendoza",
    category: "Lighting & SFX",
    specialty: "Lighting supplier — stage wash, beams, and atmosphere",
    email: "ops@sinaglighting.ph",
    phone: "+63 917 555 0103",
    location: "Quezon City",
    leadTime: "24h",
  },
  "sample-equipment": {
    contactPerson: "Roberto Lim",
    category: "Equipment Rental",
    specialty: "Equipment rental supplier — staging, power, and rigging",
    email: "rentals@bayanihanequip.ph",
    phone: "+63 917 555 0104",
    location: "Pasig",
    leadTime: "48h",
  },
  "sample-furniture": {
    contactPerson: "Sofia Castillo",
    category: "Furniture & Decor",
    specialty: "Furniture rental supplier — banquet seating and tables",
    email: "orders@narratables.ph",
    phone: "+63 917 555 0105",
    location: "Mandaluyong",
    leadTime: "24h",
  },
  "sample-production": {
    contactPerson: "Andrea Tan",
    category: "Production Support",
    specialty: "Production supplier — custom scenic builds and fabrication",
    email: "prod@tanghalan.ph",
    phone: "+63 917 555 0106",
    location: "Manila",
    leadTime: "72h",
  },
}

export const SEED_RENTAL_VENDOR_IDS = new Set([
  "sample-audio",
  "sample-av",
  "sample-lighting",
  "sample-equipment",
  "sample-furniture",
  "sample-production",
])

export function buildSeedVendors(): VendorRecord[] {
  const now = "2026-04-13T18:00:00.000Z"
  return rentalVendors.map((rv) => {
    const details = SEED_VENDOR_DETAILS[rv.id]
    return {
      id: rv.id,
      name: rv.company,
      contactPerson: details?.contactPerson ?? "Operations Desk",
      ...(SEED_RENTAL_VENDOR_IDS.has(rv.id)
        ? { vendorType: "Rental Asset" as const }
        : {}),
      category: details?.category ?? rv.supplierType,
      specialty: details?.specialty ?? rv.supplierType,
      email: details?.email ?? "",
      phone: details?.phone ?? "",
      location: details?.location ?? "Metro Manila",
      leadTime: details?.leadTime ?? "24h",
      status: "Active",
      ...(rv.legacyCompanies ? { legacyCompanies: [...rv.legacyCompanies] } : {}),
      createdAt: now,
      updatedAt: now,
    }
  })
}

export type VendorInput = {
  name: string
  contactPerson: string
  vendorType?: VendorType
  category: string
  specialty: string
  email: string
  phone: string
  location: string
  leadTime?: string
  status: VendorStatus
}

export type VendorValidationErrors = Partial<
  Record<keyof VendorInput, string>
>

const VALID_STATUSES: VendorStatus[] = ["Active", "On Hold", "Inactive"]
const VALID_VENDOR_TYPES: VendorType[] = ["Event Asset", "Rental Asset"]

export function validateVendorInput(payload: VendorInput): {
  errors: VendorValidationErrors
  parsed?: VendorInput & { vendorType: VendorType }
} {
  const errors: VendorValidationErrors = {}
  const name = String(payload.name ?? "").trim()
  const contactPerson = String(payload.contactPerson ?? "").trim()
  const vendorType: VendorType = VALID_VENDOR_TYPES.includes(
    payload.vendorType as VendorType,
  )
    ? (payload.vendorType as VendorType)
    : "Event Asset"
  const category = String(payload.category ?? "").trim()
  const specialty = String(payload.specialty ?? "").trim()
  const email = String(payload.email ?? "").trim()
  const phone = String(payload.phone ?? "").trim()
  const location = String(payload.location ?? "").trim()
  const leadTime = String(payload.leadTime ?? "").trim()
  const status: VendorStatus = VALID_STATUSES.includes(payload.status)
    ? payload.status
    : "Active"

  if (!name) errors.name = "Enter a vendor name."
  if (!category) {
    errors.category =
      vendorType === "Rental Asset"
        ? "Select a rental category."
        : "Enter a category."
  }
  if (!contactPerson) errors.contactPerson = "Enter a contact person."
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = "Enter a valid contact email."
  }

  if (Object.keys(errors).length > 0) {
    return { errors }
  }

  return {
    errors,
    parsed: {
      name,
      contactPerson,
      vendorType,
      category,
      specialty,
      email,
      phone,
      location: location || "Not specified",
      leadTime,
      status,
    },
  }
}

export function isVendorReferenced(
  state: OperationsStoreState,
  vendorId: string,
): boolean {
  if (state.inventory.some((item) => item.primaryVendorId === vendorId)) {
    return true
  }
  if (
    state.orderRequests.some((order) =>
      order.rentals.some((rental) => rental.vendorId === vendorId),
    )
  ) {
    return true
  }
  const vendor = (state.vendors ?? []).find((v) => v.id === vendorId)
  if (vendor) {
    const names = new Set(
      [vendor.name, ...(vendor.legacyCompanies ?? [])]
        .map((n) => n.trim().toLowerCase())
        .filter(Boolean),
    )
    if (
      state.acquisitions.some((acq) =>
        names.has(acq.supplierName.trim().toLowerCase()),
      )
    ) {
      return true
    }
  }
  return false
}

function slugifyVendorId(name: string, existingIds: Set<string>): string {
  const baseSlug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28)
  const prefix = `vnd-${baseSlug || "supplier"}`
  if (!existingIds.has(prefix)) return prefix
  let counter = 2
  while (existingIds.has(`${prefix}-${counter}`)) {
    counter += 1
  }
  return `${prefix}-${counter}`
}

export const PENDING_VENDOR_TX_KEY = "lumiere.operations.pendingVendorTx.v1"

export type PendingVendorTxStatus = "prepared" | "applied" | "audit_recorded" | "rolled_back"

export interface PendingVendorTransaction {
  operationId: string
  action: "Vendor created" | "Vendor updated" | "Vendor deleted"
  vendorId: string
  targetLabel: string
  description: string
  actor: {
    accountId?: number | string | null
    email: string
    name: string
    role: string
  }
  createdAt: string
  status?: PendingVendorTxStatus
  previousUpdatedAt?: string
  expectedUpdatedAt?: string
  expectedArchived?: boolean
}

type VendorTxReadStatus = "valid" | "missing" | "corrupted" | "inaccessible"

function isValidPendingVendorTx(item: unknown): item is PendingVendorTransaction {
  if (!item || typeof item !== "object") return false
  const c = item as Partial<PendingVendorTransaction>
  return (
    typeof c.operationId === "string" &&
    c.operationId.length > 0 &&
    (c.action === "Vendor created" ||
      c.action === "Vendor updated" ||
      c.action === "Vendor deleted") &&
    typeof c.vendorId === "string" &&
    c.vendorId.length > 0 &&
    typeof c.targetLabel === "string" &&
    typeof c.createdAt === "string" &&
    Boolean(c.actor && typeof c.actor === "object" && typeof c.actor.email === "string")
  )
}

function readPendingVendorTransactionsWithStatus(): {
  status: VendorTxReadStatus
  entries: PendingVendorTransaction[]
} {
  if (typeof window === "undefined") return { status: "missing", entries: [] }
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(PENDING_VENDOR_TX_KEY)
    if (raw === null) return { status: "missing", entries: [] }
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return { status: "corrupted", entries: [] }
    }
    const validEntries = parsed.filter(isValidPendingVendorTx)
    if (validEntries.length !== parsed.length) {
      return { status: "corrupted", entries: validEntries }
    }
    return { status: "valid", entries: validEntries }
  } catch {
    return { status: raw !== null ? "corrupted" : "inaccessible", entries: [] }
  }
}

function writePendingVendorTransactions(entries: PendingVendorTransaction[]): void {
  if (typeof window === "undefined") return
  if (entries.length === 0) {
    window.localStorage.removeItem(PENDING_VENDOR_TX_KEY)
    if (window.localStorage.getItem(PENDING_VENDOR_TX_KEY) !== null) {
      throw new Error("Failed to clear pending vendor transactions.")
    }
    return
  }
  verifiedStorageSetItem(window.localStorage, PENDING_VENDOR_TX_KEY, JSON.stringify(entries))
}

function savePendingVendorTransaction(entry: PendingVendorTransaction): void {
  const read = readPendingVendorTransactionsWithStatus()
  if (read.status === "corrupted" || read.status === "inaccessible") {
    throw new Error("Vendor recovery journal is unavailable or corrupted.")
  }
  const existing = read.entries.filter(
    (e) => e.operationId !== entry.operationId,
  )
  writePendingVendorTransactions([...existing, entry])
}

function clearPendingVendorTransaction(operationId: string): boolean {
  try {
    const read = readPendingVendorTransactionsWithStatus()
    if (read.status === "corrupted" || read.status === "inaccessible") {
      return false
    }
    const remaining = read.entries.filter(
      (e) => e.operationId !== operationId,
    )
    writePendingVendorTransactions(remaining)
    return true
  } catch {
    return false
  }
}

async function reconcilePendingVendorTransactionsInternal(
  context: StorageLockContext,
): Promise<boolean> {
  const read = readPendingVendorTransactionsWithStatus()
  if (read.status === "corrupted" || read.status === "inaccessible") {
    return false
  }
  const pending = read.entries
  if (pending.length === 0) return true
  if (isOperationsStorageCorrupted()) return false

  const opsRes = readAuthoritativeOperationsStore()
  const authRes = readAuthoritativeAuthState()
  if (!opsRes.ok || !authRes.ok) {
    // Never infer missing vendors or audits when authoritative storage is unreadable; preserve journal.
    return false
  }

  const ops = opsRes.state
  const authAudit = authRes.state.audit
  let allOk = true

  for (const tx of pending) {
    const vendor = (ops.vendors ?? []).find((v) => v.id === tx.vendorId)
    const auditExists = authAudit.some(
      (e) => e.operationId === tx.operationId && e.action === tx.action,
    )

    if (auditExists || tx.status === "audit_recorded" || tx.status === "rolled_back") {
      clearPendingVendorTransaction(tx.operationId)
      continue
    }

    // Verify the business mutation actually persisted before recording an audit.
    let businessChangeConfirmed = false
    let neverApplied = false

    if (tx.action === "Vendor created") {
      if (!vendor) {
        neverApplied = true
      } else {
        businessChangeConfirmed = true
      }
    } else if (tx.action === "Vendor updated") {
      if (!vendor) {
        neverApplied = tx.status === "prepared"
      } else if (tx.status === "applied") {
        businessChangeConfirmed = true
      } else if (tx.expectedUpdatedAt && vendor.updatedAt === tx.expectedUpdatedAt) {
        businessChangeConfirmed = true
      } else if (tx.previousUpdatedAt && vendor.updatedAt === tx.previousUpdatedAt) {
        neverApplied = true
      } else {
        neverApplied = tx.status === "prepared" && !tx.expectedUpdatedAt
      }
    } else if (tx.action === "Vendor deleted") {
      if (tx.expectedArchived === false) {
        if (!vendor) {
          businessChangeConfirmed = true
        } else {
          neverApplied = true
        }
      } else if (tx.expectedArchived === true) {
        if (
          vendor &&
          vendor.status === "Inactive" &&
          (!tx.expectedUpdatedAt || vendor.updatedAt === tx.expectedUpdatedAt || vendor.archivedAt === tx.expectedUpdatedAt)
        ) {
          businessChangeConfirmed = true
        } else if (vendor && vendor.status !== "Inactive" && (!tx.previousUpdatedAt || vendor.updatedAt === tx.previousUpdatedAt)) {
          neverApplied = true
        }
      } else {
        if (!vendor || vendor.status === "Inactive") {
          businessChangeConfirmed = true
        } else {
          neverApplied = true
        }
      }
    }

    if (neverApplied) {
      clearPendingVendorTransaction(tx.operationId)
      continue
    }

    if (!businessChangeConfirmed) {
      allOk = false
      continue
    }

    try {
      await recordWorkflowAuditCoordinated(
        {
          actor: tx.actor,
          fallbackRole: "Warehouse Operations Manager",
          action: tx.action,
          target: { type: "vendor", id: tx.vendorId, label: tx.targetLabel },
          description: tx.description,
          operationId: tx.operationId,
          requirePersistence: true,
        },
        context,
      )
      if (!clearPendingVendorTransaction(tx.operationId)) {
        allOk = false
      }
    } catch {
      allOk = false
    }
  }
  return allOk
}

export async function reconcilePendingVendorTransactionsCoordinated(
  context?: StorageLockContext,
): Promise<boolean> {
  return withOperationsAndAuthLocks(
    (ctx) => reconcilePendingVendorTransactionsInternal(ctx),
    context,
  )
}

export async function createVendor(
  actor: OpsActor,
  payload: VendorInput,
): Promise<
  | { ok: true; vendor: VendorRecord }
  | { ok: false; error: string; errors?: VendorValidationErrors }
> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only Warehouse Operations Managers can create vendors.",
    }
  }
  const validation = validateVendorInput(payload)
  if (!validation.parsed) {
    const first =
      Object.values(validation.errors).find(Boolean) ??
      "Check the highlighted fields."
    return { ok: false, error: first, errors: validation.errors }
  }
  const { parsed } = validation

  return withOperationsAndAuthLocks(async (ctx) => {
    await reconcilePendingVendorTransactionsInternal(ctx)

    const currentOps = readOperationsStore()
    const currentVendors = Array.isArray(currentOps.vendors) ? currentOps.vendors : []
    const preDuplicate = currentVendors.some(
      (v) => v.name.trim().toLowerCase() === parsed.name.toLowerCase(),
    )
    if (preDuplicate) {
      return {
        ok: false as const,
        error: `A vendor named "${parsed.name}" already exists.`,
        errors: { name: "Vendor name must be unique." },
      }
    }

    const historicalIds = new Set<string>(currentVendors.map((v) => v.id))
    for (const id of currentOps.deletedVendorIds ?? []) historicalIds.add(id)
    for (const acq of currentOps.acquisitions) {
      if (acq.vendorId) historicalIds.add(acq.vendorId)
    }
    for (const def of currentOps.deficitQueue) {
      if (def.preferredVendorId) historicalIds.add(def.preferredVendorId)
    }
    for (const inv of currentOps.inventory) {
      if (inv.primaryVendorId) historicalIds.add(inv.primaryVendorId)
    }
    const plannedId = slugifyVendorId(parsed.name, historicalIds)
    const operationId = `vendor-create:${plannedId}`
    const pendingTx: PendingVendorTransaction = {
      operationId,
      action: "Vendor created",
      vendorId: plannedId,
      targetLabel: `${parsed.name} (${plannedId})`,
      description: `Created vendor "${parsed.name}" (${parsed.category}).`,
      actor: {
        accountId: actor.accountId ?? null,
        email: actor.email,
        name: actor.name,
        role: actor.role,
      },
      createdAt: new Date().toISOString(),
      status: "prepared",
    }

    try {
      savePendingVendorTransaction(pendingTx)
    } catch (err) {
      return { ok: false, error: getStorageErrorMessage(err) }
    }

    let res:
      | { ok: true; vendor: VendorRecord }
      | { ok: false; error: string; errors?: VendorValidationErrors }
    try {
      res = await mutateOperationsStoreCoordinated(
        (draft) => {
          const vendors = Array.isArray(draft.vendors) ? draft.vendors : []
          const duplicate = vendors.some(
            (v) => v.name.trim().toLowerCase() === parsed.name.toLowerCase(),
          )
          if (duplicate) {
            return {
              ok: false as const,
              error: `A vendor named "${parsed.name}" already exists.`,
              errors: { name: "Vendor name must be unique." },
            }
          }

          const now = pendingTx.createdAt
          const vendor: VendorRecord = {
            id: plannedId,
            ...parsed,
            status: "Active",
            leadTime: parsed.leadTime ?? "",
            createdAt: now,
            updatedAt: now,
          }
          draft.vendors = [vendor, ...vendors]
          return { ok: true as const, vendor }
        },
        { rollbackOnStorageFailure: true, policy: operationPolicy("vendor:create", "warehouse", "create vendor", actor) },
        ctx,
      )
    } catch (err) {
      clearPendingVendorTransaction(operationId)
      return { ok: false, error: getStorageErrorMessage(err) }
    }

    if (!res.ok) {
      clearPendingVendorTransaction(operationId)
      return res
    }
    try {
      savePendingVendorTransaction({ ...pendingTx, status: "applied" })
    } catch {
      // Best-effort status upgrade
    }

    try {
      await recordWorkflowAuditCoordinated(
        {
          actor,
          fallbackRole: "Warehouse Operations Manager",
          action: "Vendor created",
          target: { type: "vendor", id: res.vendor.id, label: pendingTx.targetLabel },
          description: pendingTx.description,
          operationId,
          requirePersistence: true,
        },
        ctx,
      )
      clearPendingVendorTransaction(operationId)
    } catch (err) {
      try {
        await mutateOperationsStoreCoordinated(
          (draft) => {
            draft.vendors = (draft.vendors ?? []).filter((v) => v.id !== res.vendor.id)
          },
          { rollbackOnStorageFailure: true, policy: reconciliationPolicy },
          ctx,
        )
        // Rollback succeeded; safe to clear pending journal.
        clearPendingVendorTransaction(operationId)
      } catch {
        // Rollback also failed: keep pendingTx in PENDING_VENDOR_TX_KEY for recovery on refresh/retry!
      }
      return { ok: false, error: getStorageErrorMessage(err) }
    }
    return res
  })
}

export async function updateVendor(
  actor: OpsActor,
  vendorId: string,
  payload: VendorInput,
): Promise<
  | { ok: true; vendor: VendorRecord }
  | { ok: false; error: string; errors?: VendorValidationErrors }
> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only Warehouse Operations Managers can update vendors.",
    }
  }
  const validation = validateVendorInput(payload)
  if (!validation.parsed) {
    const first =
      Object.values(validation.errors).find(Boolean) ??
      "Check the highlighted fields."
    return { ok: false, error: first, errors: validation.errors }
  }
  const { parsed } = validation

  return withOperationsAndAuthLocks(async (ctx) => {
    await reconcilePendingVendorTransactionsInternal(ctx)

    const currentOps = readOperationsStore()
    const currentExisting = (currentOps.vendors ?? []).find((v) => v.id === vendorId)
    if (!currentExisting) {
      return { ok: false as const, error: "Vendor not found." }
    }
    const operationId = `vendor-update:${vendorId}:${Date.now()}`
    const txTimestamp = new Date().toISOString()
    const pendingTx: PendingVendorTransaction = {
      operationId,
      action: "Vendor updated",
      vendorId,
      targetLabel: `${parsed.name} (${vendorId})`,
      description: `Updated vendor "${parsed.name}" (${parsed.status}).`,
      actor: {
        accountId: actor.accountId ?? null,
        email: actor.email,
        name: actor.name,
        role: actor.role,
      },
      createdAt: txTimestamp,
      status: "prepared",
      previousUpdatedAt: currentExisting.updatedAt,
      expectedUpdatedAt: txTimestamp,
    }
    try {
      savePendingVendorTransaction(pendingTx)
    } catch (err) {
      return { ok: false, error: getStorageErrorMessage(err) }
    }

    let previousVendor: VendorRecord | null = null
    let res:
      | { ok: true; vendor: VendorRecord }
      | { ok: false; error: string; errors?: VendorValidationErrors }
    try {
      res = await mutateOperationsStoreCoordinated(
        (draft) => {
          const vendors = Array.isArray(draft.vendors) ? draft.vendors : []
          const existing = vendors.find((v) => v.id === vendorId)
          if (!existing) {
            return { ok: false as const, error: "Vendor not found." }
          }
          previousVendor = { ...existing }
          const duplicate = vendors.some(
            (v) =>
              v.id !== vendorId &&
              v.name.trim().toLowerCase() === parsed.name.toLowerCase(),
          )
          if (duplicate) {
            return {
              ok: false as const,
              error: `Another vendor named "${parsed.name}" already exists.`,
              errors: { name: "Vendor name must be unique." },
            }
          }

          const now = txTimestamp
          existing.name = parsed.name
          existing.contactPerson = parsed.contactPerson
          existing.vendorType = parsed.vendorType
          existing.category = parsed.category
          existing.specialty = parsed.specialty
          existing.email = parsed.email
          existing.phone = parsed.phone
          existing.location = parsed.location
          if (parsed.leadTime !== undefined && parsed.leadTime !== "") {
            existing.leadTime = parsed.leadTime
          }
          existing.status = parsed.status
          existing.updatedAt = now
          if (parsed.status !== "Inactive") {
            delete existing.archivedAt
            delete existing.archivedByEmail
            delete existing.archivedByName
          }
          return { ok: true as const, vendor: { ...existing } }
        },
        { rollbackOnStorageFailure: true, policy: operationPolicy("vendor:update", "warehouse", "update vendor", actor) },
        ctx,
      )
    } catch (err) {
      clearPendingVendorTransaction(operationId)
      return { ok: false, error: getStorageErrorMessage(err) }
    }
    if (!res.ok) {
      clearPendingVendorTransaction(operationId)
      return res
    }
    if (res.ok) {
      try {
        savePendingVendorTransaction({ ...pendingTx, status: "applied" })
      } catch {
        // Best-effort status upgrade
      }
      try {
        await recordWorkflowAuditCoordinated(
          {
            actor,
            fallbackRole: "Warehouse Operations Manager",
            action: "Vendor updated",
            target: { type: "vendor", id: res.vendor.id, label: `${res.vendor.name} (${res.vendor.id})` },
            description: `Updated vendor "${res.vendor.name}" (${res.vendor.status}).`,
            operationId,
            requirePersistence: true,
          },
          ctx,
        )
        clearPendingVendorTransaction(operationId)
      } catch (err) {
        if (previousVendor) {
          const snapshot = previousVendor
          try {
            await mutateOperationsStoreCoordinated(
              (draft) => {
                draft.vendors = (draft.vendors ?? []).map((v) =>
                  v.id === vendorId && v.updatedAt === txTimestamp ? snapshot : v,
                )
              },
              { rollbackOnStorageFailure: true, policy: reconciliationPolicy },
              ctx,
            )
            clearPendingVendorTransaction(operationId)
          } catch {
            // Rollback also failed: keep pendingTx for recovery on refresh/retry
          }
        }
        return { ok: false, error: getStorageErrorMessage(err) }
      }
    }
    return res
  })
}

export async function deleteOrArchiveVendor(
  actor: OpsActor,
  vendorId: string,
): Promise<
  | { ok: true; archived: boolean; vendor?: VendorRecord }
  | { ok: false; error: string }
> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only Warehouse Operations Managers can remove or archive vendors.",
    }
  }
  return withOperationsAndAuthLocks(async (ctx) => {
    await reconcilePendingVendorTransactionsInternal(ctx)

    const currentOps = readOperationsStore()
    const currentExisting = (currentOps.vendors ?? []).find((v) => v.id === vendorId)
    if (!currentExisting) {
      return { ok: false as const, error: "Vendor not found." }
    }
    const willArchive = isVendorReferenced(currentOps, vendorId)
    let vendorLabel = `${currentExisting.name} (${currentExisting.id})`
    const operationId = `vendor-delete:${vendorId}`
    const txTimestamp = new Date().toISOString()
    const pendingTx: PendingVendorTransaction = {
      operationId,
      action: "Vendor deleted",
      vendorId,
      targetLabel: vendorLabel,
      description: willArchive
        ? `Archived referenced vendor ${vendorLabel}.`
        : `Deleted vendor ${vendorLabel}.`,
      actor: {
        accountId: actor.accountId ?? null,
        email: actor.email,
        name: actor.name,
        role: actor.role,
      },
      createdAt: txTimestamp,
      status: "prepared",
      previousUpdatedAt: currentExisting.updatedAt,
      expectedUpdatedAt: txTimestamp,
      expectedArchived: willArchive,
    }
    try {
      savePendingVendorTransaction(pendingTx)
    } catch (err) {
      return { ok: false, error: getStorageErrorMessage(err) }
    }

    let previousVendor: VendorRecord | null = null
    let previousIndex = -1
    let res:
      | { ok: true; archived: boolean; vendor?: VendorRecord }
      | { ok: false; error: string }
    try {
      res = await mutateOperationsStoreCoordinated(
        (draft) => {
          const vendors = Array.isArray(draft.vendors) ? draft.vendors : []
          const idx = vendors.findIndex((v) => v.id === vendorId)
          if (idx === -1) {
            return { ok: false as const, error: "Vendor not found." }
          }
          const existing = vendors[idx]
          previousVendor = { ...existing }
          previousIndex = idx
          vendorLabel = `${existing.name} (${existing.id})`

          if (isVendorReferenced(draft, vendorId)) {
            const now = txTimestamp
            existing.status = "Inactive"
            existing.archivedAt = existing.archivedAt ?? now
            existing.archivedByEmail = actor.email.toLowerCase()
            existing.archivedByName = actor.name
            existing.updatedAt = now
            return { ok: true as const, archived: true, vendor: { ...existing } }
          }

          draft.vendors = vendors.filter((v) => v.id !== vendorId)
          draft.deletedVendorIds = [
            ...(draft.deletedVendorIds ?? []).filter((id) => id !== vendorId),
            vendorId,
          ]
          return { ok: true as const, archived: false }
        },
        { rollbackOnStorageFailure: true, policy: operationPolicy("vendor:delete", "warehouse", "delete or archive vendor", actor) },
        ctx,
      )
    } catch (err) {
      clearPendingVendorTransaction(operationId)
      return { ok: false, error: getStorageErrorMessage(err) }
    }
    if (!res.ok) {
      clearPendingVendorTransaction(operationId)
      return res
    }
    if (res.ok) {
      try {
        savePendingVendorTransaction({
          ...pendingTx,
          status: "applied",
          expectedArchived: res.archived,
        })
      } catch {
        // Best-effort status upgrade
      }
      try {
        await recordWorkflowAuditCoordinated(
          {
            actor,
            fallbackRole: "Warehouse Operations Manager",
            action: "Vendor deleted",
            target: { type: "vendor", id: vendorId, label: vendorLabel },
            description: res.archived
              ? `Archived referenced vendor ${vendorLabel}.`
              : `Deleted vendor ${vendorLabel}.`,
            operationId,
            requirePersistence: true,
          },
          ctx,
        )
        clearPendingVendorTransaction(operationId)
      } catch (err) {
        if (previousVendor) {
          const snapshot = previousVendor
          try {
            await mutateOperationsStoreCoordinated(
              (draft) => {
                const list = Array.isArray(draft.vendors) ? [...draft.vendors] : []
                const existingIdx = list.findIndex((v) => v.id === vendorId)
                if (existingIdx !== -1) {
                  list[existingIdx] = snapshot
                } else {
                  const insertAt = Math.max(0, Math.min(previousIndex, list.length))
                  list.splice(insertAt, 0, snapshot)
                }
                draft.vendors = list
              },
              { rollbackOnStorageFailure: true, policy: reconciliationPolicy },
              ctx,
            )
            clearPendingVendorTransaction(operationId)
          } catch {
            // Rollback also failed: keep pendingTx for recovery on refresh/retry
          }
        }
        return { ok: false, error: getStorageErrorMessage(err) }
      }
    }
    return res
  })
}

export function getVendorSelectOptions(
  vendors: VendorRecord[],
  currentSelectedId?: string,
  options?: { vendorType?: VendorType },
): { value: string; label: string }[] {
  const source: VendorRecord[] =
    vendors.length > 0 ? vendors : buildSeedVendors()
  const targetType = options?.vendorType ?? "Event Asset"
  const active = source.filter(
    (v) =>
      v.status === "Active" &&
      !v.archivedAt &&
      (targetType === "Event Asset"
        ? v.vendorType !== "Rental Asset"
        : v.vendorType !== "Event Asset"),
  )
  const result = active.map((v) => ({
    value: v.id,
    label: `${v.name} — ${v.category}`,
  }))
  if (
    currentSelectedId &&
    !active.some((v) => v.id === currentSelectedId)
  ) {
    const linked = source.find((v) => v.id === currentSelectedId)
    if (linked) {
      result.unshift({
        value: linked.id,
        label: `${linked.name} — ${linked.category} (${linked.status})`,
      })
    }
  }
  return result
}

export function getEventManagerVendorList(
  vendors?: VendorRecord[],
): RentalCatalogVendor[] {
  const source =
    vendors && vendors.length > 0 ? vendors : buildSeedVendors()
  return source
    .filter((v) => v.status === "Active" && !v.archivedAt && v.vendorType !== "Event Asset")
    .map((v) => ({
      id: v.id,
      company: v.name,
      supplierType: v.category,
      ...(v.legacyCompanies ? { legacyCompanies: v.legacyCompanies } : {}),
    }))
}
