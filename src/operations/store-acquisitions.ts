import { rentalVendors } from "../features/event-manager/rentals/rental-catalog"
import { normalizeThumbnailFraming } from "../features/warehouse/background-removal/thumbnail-framing"
import { recordWorkflowAudit } from "../auth/crossRoleAudit"
import { getState as getAuthState } from "../auth/store"
import {
  resolveOpsAccountId,
  sameAccountId,
  verifyAuthenticatedWarehouseManager,
} from "./identity-helpers"
import { getManilaNowParts } from "./scheduling"
import type {
  AcquisitionOrder,
  DeficitQueueEntry,
  EstimateBasis,
  OperationsStoreState,
  StockAdjustmentOperationType,
  StockAdjustmentRecord,
  StockAdjustmentType,
  ThumbnailFraming,
  WarehouseInventoryItem,
} from "./types"
import {
  operationPolicy,
  reconciliationPolicy,
  archiveAndInvalidateLoadingChecklist,
  canUpdateManifestBeforeDeparture,
  mutateOperationsStore,
  mutateOperationsStoreCoordinated,
  readOperationsStore,
  registerDurableOperationHandler,
  type OpsActor,
} from "./store-core"
import {
  withOperationsAndAuthLocks,
  type StorageLockContext,
} from "./storage-coordination"

export type WarehouseInventoryItemInput = {
  name: string
  category: string
  description?: string
  height?: string | number
  width?: string | number
  weight?: string | number
  material?: string
  color?: string
  stock: string | number
  availableStock?: string | number
  adjustmentReason?: string
  primaryVendorId?: string
  image?: string
  thumbnailFraming?: ThumbnailFraming
  estimatedHoursPerUnitOrSet?: string | number
  estimateBasis?: EstimateBasis
  defaultSharedShiftMinCrew?: string | number
}

export type WarehouseInventoryValidationErrors = Partial<
  Record<
    | "name"
    | "category"
    | "stock"
    | "availableStock"
    | "adjustmentReason"
    | "height"
    | "width"
    | "weight"
    | "primaryVendorId"
    | "image"
    | "estimatedHoursPerUnitOrSet"
    | "defaultSharedShiftMinCrew",
    string
  >
>

function parseOptionalNonNegativeNumber(
  raw: string | number | undefined,
  label: string,
): { value?: number; error?: string } {
  if (raw === undefined || raw === null) return {}
  const trimmed = String(raw).trim()
  if (trimmed === "") return {}
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num < 0) {
    return { error: `${label} must be 0 or greater.` }
  }
  return { value: num }
}

export function validateWarehouseInventoryItemInput(
  payload: WarehouseInventoryItemInput,
  options?: { currentVendorId?: string; requireImage?: boolean },
): {
  errors: WarehouseInventoryValidationErrors
  parsed?: {
    name: string
    category: string
    description?: string
    height?: number
    width?: number
    weight?: number
    material?: string
    color?: string
    stock: number
    availableStock?: number
    primaryVendorId?: string
    image: string
    thumbnailFraming?: ThumbnailFraming
    estimatedHoursPerUnitOrSet?: number
    estimateBasis?: EstimateBasis
    defaultSharedShiftMinCrew?: number
  }
} {
  const errors: WarehouseInventoryValidationErrors = {}
  const name = String(payload.name ?? "").trim()
  const category = String(payload.category ?? "").trim()
  const description = String(payload.description ?? "").trim()
  const material = String(payload.material ?? "").trim()
  const color = String(payload.color ?? "").trim()
  const primaryVendorId = String(payload.primaryVendorId ?? "").trim()
  const image = String(payload.image ?? "").trim()

  if (options?.requireImage && !image) {
    errors.image = "Add at least one image"
  }

  if (!name) {
    errors.name = "Enter an item name."
  } else if (name.length > 120) {
    errors.name = "Keep the item name to 120 characters or fewer."
  }

  if (!category) {
    errors.category = "Select a category."
  }

  const rawStock =
    typeof payload.stock === "number"
      ? String(payload.stock)
      : String(payload.stock ?? "").trim()
  let stock = 0
  if (rawStock === "") {
    errors.stock = "Enter a stock quantity."
  } else {
    const parsedStock = Number(rawStock)
    if (!Number.isFinite(parsedStock) || parsedStock < 0) {
      errors.stock = "Stock must be 0 or greater."
    } else if (!Number.isInteger(parsedStock)) {
      errors.stock = "Stock must be a whole number."
    } else {
      stock = parsedStock
    }
  }

  let availableStock: number | undefined
  if (payload.availableStock !== undefined) {
    const rawAvailable =
      typeof payload.availableStock === "number"
        ? String(payload.availableStock)
        : String(payload.availableStock ?? "").trim()
    if (rawAvailable === "") {
      errors.availableStock = "Enter an available stock quantity."
    } else {
      const parsedAvailable = Number(rawAvailable)
      if (!Number.isFinite(parsedAvailable) || parsedAvailable < 0) {
        errors.availableStock = "Available stock must be 0 or greater."
      } else if (!Number.isInteger(parsedAvailable)) {
        errors.availableStock = "Available stock must be a whole number."
      } else if (!errors.stock && parsedAvailable > stock) {
        errors.availableStock = "Available stock cannot exceed total stock."
      } else {
        availableStock = parsedAvailable
      }
    }
  }

  const heightRes = parseOptionalNonNegativeNumber(payload.height, "Height")
  if (heightRes.error) errors.height = heightRes.error

  const widthRes = parseOptionalNonNegativeNumber(payload.width, "Width")
  if (widthRes.error) errors.width = widthRes.error

  const weightRes = parseOptionalNonNegativeNumber(payload.weight, "Weight")
  if (weightRes.error) errors.weight = weightRes.error

  const estHoursRes = parseOptionalNonNegativeNumber(
    payload.estimatedHoursPerUnitOrSet,
    "Estimated labor hours",
  )
  if (estHoursRes.error) {
    errors.estimatedHoursPerUnitOrSet = estHoursRes.error
  } else if (estHoursRes.value !== undefined && estHoursRes.value <= 0) {
    errors.estimatedHoursPerUnitOrSet = "Estimated labor hours must be greater than 0."
  }

  const minCrewRes = parseOptionalNonNegativeNumber(
    payload.defaultSharedShiftMinCrew,
    "Default minimum simultaneous crew",
  )
  if (minCrewRes.error) {
    errors.defaultSharedShiftMinCrew = minCrewRes.error
  } else if (
    minCrewRes.value !== undefined &&
    (minCrewRes.value < 1 || !Number.isInteger(minCrewRes.value))
  ) {
    errors.defaultSharedShiftMinCrew =
      "Default minimum crew must be a whole number of at least 1."
  }

  const estimateBasis: EstimateBasis | undefined =
    payload.estimateBasis === "complete-set"
      ? "complete-set"
      : payload.estimateBasis === "per-unit"
        ? "per-unit"
        : estHoursRes.value !== undefined
          ? "per-unit"
          : undefined

  if (primaryVendorId) {
    const storeVendors = readOperationsStore().vendors ?? []
    const matchedVendor = storeVendors.find((v) => v.id === primaryVendorId)
    if (matchedVendor) {
      if (
        matchedVendor.status !== "Active" &&
        primaryVendorId !== options?.currentVendorId
      ) {
        errors.primaryVendorId = `Vendor "${matchedVendor.name}" is ${matchedVendor.status} and unavailable for new selections.`
      }
    } else if (!rentalVendors.some((v) => v.id === primaryVendorId)) {
      errors.primaryVendorId = "Choose a valid supplier from the catalog."
    }
  }

  if (Object.keys(errors).length > 0) {
    return { errors }
  }

  const thumbnailFraming = normalizeThumbnailFraming(payload.thumbnailFraming)

  return {
    errors,
    parsed: {
      name,
      category,
      ...(description ? { description } : {}),
      ...(heightRes.value !== undefined ? { height: heightRes.value } : {}),
      ...(widthRes.value !== undefined ? { width: widthRes.value } : {}),
      ...(weightRes.value !== undefined ? { weight: weightRes.value } : {}),
      ...(material ? { material } : {}),
      ...(color ? { color } : {}),
      stock,
      ...(availableStock !== undefined ? { availableStock } : {}),
      ...(primaryVendorId ? { primaryVendorId } : {}),
      image,
      ...(thumbnailFraming ? { thumbnailFraming } : {}),
      ...(estHoursRes.value !== undefined
        ? { estimatedHoursPerUnitOrSet: estHoursRes.value }
        : {}),
      ...(estimateBasis !== undefined ? { estimateBasis } : {}),
      ...(minCrewRes.value !== undefined
        ? { defaultSharedShiftMinCrew: minCrewRes.value }
        : {}),
    },
  }
}

function applyAddWarehouseInventoryCategory(
  draft: OperationsStoreState,
  trimmed: string,
  defaultCategories: string[],
  pendingCreatedAt?: string,
) {
  const normalized = trimmed.toLowerCase()
  const deletedAt = draft.deletedInventoryCategoryTimestamps?.[normalized]
  if (pendingCreatedAt && deletedAt && deletedAt >= pendingCreatedAt) {
    return {
      ok: false as const,
      error: "This category has already been deleted.",
      superseded: true,
    }
  }
  const deletedSet = new Set(
    (draft.deletedInventoryCategories ?? []).map((c) => c.trim().toLowerCase()),
  )
  const existing = [
    ...defaultCategories.filter((c) => !deletedSet.has(c.trim().toLowerCase())),
    ...(draft.customInventoryCategories ?? []),
    ...draft.inventory.map((item) => item.category),
  ]
  if (existing.some((cat) => cat.trim().toLowerCase() === normalized)) {
    return { ok: false as const, error: "That category already exists." }
  }
  draft.deletedInventoryCategories = (draft.deletedInventoryCategories ?? []).filter(
    (c) => c.trim().toLowerCase() !== normalized,
  )
  if (draft.deletedInventoryCategoryTimestamps?.[normalized]) {
    const nextTimestamps = { ...draft.deletedInventoryCategoryTimestamps }
    delete nextTimestamps[normalized]
    draft.deletedInventoryCategoryTimestamps = nextTimestamps
  }
  draft.categoryGenerations = {
    ...(draft.categoryGenerations ?? {}),
    [normalized]: `catgen-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  }
  draft.customInventoryCategories = [
    ...(draft.customInventoryCategories ?? []),
    trimmed,
  ]
  return { ok: true as const, category: trimmed }
}

function authorizeWarehouseManagerRetry(
  activeAccountId: number | null,
  ownerAccountId: number | null,
  fallbackActor?: OpsActor,
  unauthorizedMessage = "You no longer have permission to perform this warehouse action.",
): { ok: true } | { ok: false; error: string } {
  if (activeAccountId === null) {
    return {
      ok: false,
      error: "Sign in again to continue.",
    }
  }
  if (ownerAccountId !== null && String(ownerAccountId) !== String(activeAccountId)) {
    return {
      ok: false,
      error: "Sign in with the account that started this action.",
    }
  }
  if (!isAccountAuthorizedForWarehouseManager(activeAccountId, fallbackActor)) {
    return {
      ok: false,
      error: unauthorizedMessage,
    }
  }
  return { ok: true }
}

registerDurableOperationHandler(
  "addWarehouseInventoryCategory",
  (draft, rawPayload, ownerAccountId, createdAt) => {
    const authCheck = authorizeWarehouseManagerRetry(
      ownerAccountId,
      ownerAccountId,
      undefined,
      "You no longer have permission to add categories.",
    )
    if (!authCheck.ok) {
      return authCheck
    }
    if (!rawPayload || typeof rawPayload !== "object") {
      return { ok: false as const, error: "This action could not be recovered safely." }
    }
    const p = rawPayload as { trimmed?: unknown; defaultCategories?: unknown; createdAt?: unknown }
    if (typeof p.trimmed !== "string" || !p.trimmed.trim()) {
      return { ok: false as const, error: "Enter a category name." }
    }
    const defaults = Array.isArray(p.defaultCategories)
      ? p.defaultCategories.filter((c): c is string => typeof c === "string")
      : []
    const effectiveCreatedAt =
      typeof p.createdAt === "string" ? p.createdAt : createdAt
    return applyAddWarehouseInventoryCategory(
      draft,
      p.trimmed.trim(),
      defaults,
      effectiveCreatedAt,
    )
  },
)

export async function addWarehouseInventoryCategory(
  rawName: string,
  defaultCategories: string[] = [],
  options?: { operationId?: string },
): Promise<{ ok: true; category: string } | { ok: false; error: string }> {
  const trimmed = rawName.trim()
  if (!trimmed) {
    return { ok: false, error: "Enter a category name." }
  }
  const createdAt = new Date().toISOString()

  try {
    return await mutateOperationsStoreCoordinated(
      (draft) => applyAddWarehouseInventoryCategory(draft, trimmed, defaultCategories, createdAt),
      {
        operationId: options?.operationId,
        policy: {
          action: "inventory:category:add",
          allowedRoles: ["Warehouse Operations Manager"],
          unauthorizedMessage: "You no longer have permission to add categories.",
        },
        recovery: {
          operationId: options?.operationId,
          opType: "addWarehouseInventoryCategory",
          payload: { trimmed, defaultCategories, createdAt },
        },
      },
    )
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not save category.",
    }
  }
}

export async function deleteWarehouseInventoryCategory(
  rawCategoryName: string,
  rawReplacementCategory?: string,
): Promise<
  | {
    ok: true
    deletedCategory: string
    reassignedCount: number
    replacementCategory?: string
  }
  | { ok: false; error: string }
> {
  const target = rawCategoryName.trim()
  if (!target) {
    return { ok: false, error: "Select a category to delete." }
  }

  const replacement = rawReplacementCategory?.trim() ?? ""
  const normalizedTarget = target.toLowerCase()
  const normalizedReplacement = replacement.toLowerCase()
  const currentSnapshot = readOperationsStore()
  const expectedGeneration =
    currentSnapshot.categoryGenerations?.[normalizedTarget] ?? "gen-legacy"

  try {
    return await mutateOperationsStoreCoordinated(
      (draft) => {
        const existsInCustom = (draft.customInventoryCategories ?? []).some(
          (c) => c.trim().toLowerCase() === normalizedTarget,
        )
        const matchingItems = draft.inventory.filter(
          (item) => item.category.trim().toLowerCase() === normalizedTarget,
        )
        if (!existsInCustom && matchingItems.length === 0) {
          return {
            ok: false as const,
            error: "This record has already been deleted.",
            superseded: true,
          }
        }
        const currentGeneration =
          draft.categoryGenerations?.[normalizedTarget] ?? "gen-legacy"
        if (currentGeneration !== expectedGeneration) {
          return {
            ok: false as const,
            error: "This record has been replaced. Review the latest information.",
            superseded: true,
          }
        }

        if (matchingItems.length > 0) {
          if (!replacement) {
            return {
              ok: false as const,
              error: "Choose a replacement category for assets using this category.",
            }
          }
          if (normalizedReplacement === normalizedTarget) {
            return {
              ok: false as const,
              error: "Replacement category must be different from the deleted category.",
            }
          }
          const replacementDeleted = (draft.deletedInventoryCategories ?? []).some(
            (c) => c.trim().toLowerCase() === normalizedReplacement,
          )
          if (replacementDeleted) {
            return {
              ok: false as const,
              error: "The selected replacement category has already been deleted.",
            }
          }
          for (const item of matchingItems) {
            item.category = replacement
          }
          draft.deletedInventoryCategories = (draft.deletedInventoryCategories ?? []).filter(
            (c) => c.trim().toLowerCase() !== normalizedReplacement,
          )
        }

        draft.customInventoryCategories = (draft.customInventoryCategories ?? []).filter(
          (c) => c.trim().toLowerCase() !== normalizedTarget,
        )

        const alreadyDeleted = (draft.deletedInventoryCategories ?? []).some(
          (c) => c.trim().toLowerCase() === normalizedTarget,
        )
        if (!alreadyDeleted) {
          draft.deletedInventoryCategories = [
            ...(draft.deletedInventoryCategories ?? []),
            target,
          ]
        }
        if (draft.categoryGenerations?.[normalizedTarget]) {
          const nextGens = { ...draft.categoryGenerations }
          delete nextGens[normalizedTarget]
          draft.categoryGenerations = nextGens
        }
        draft.deletedInventoryCategoryTimestamps = {
          ...(draft.deletedInventoryCategoryTimestamps ?? {}),
          [normalizedTarget]: new Date().toISOString(),
        }

        return {
          ok: true as const,
          deletedCategory: target,
          reassignedCount: matchingItems.length,
          ...(matchingItems.length > 0 ? { replacementCategory: replacement } : {}),
        }
      },
      {
        policy: {
          action: "inventory:category:delete",
          allowedRoles: ["Warehouse Operations Manager"],
          unauthorizedMessage: "You no longer have permission to delete categories.",
        },
      },
    )
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not delete category.",
    }
  }
}

export async function createWarehouseInventoryItem(
  payload: WarehouseInventoryItemInput,
): Promise<
  | { ok: true; item: WarehouseInventoryItem }
  | { ok: false; error: string; errors: WarehouseInventoryValidationErrors }
> {
  const validation = validateWarehouseInventoryItemInput(payload, {
    requireImage: true,
  })
  if (!validation.parsed) {
    const firstError =
      Object.values(validation.errors).find(Boolean) ?? "Check the highlighted fields."
    return { ok: false, error: firstError, errors: validation.errors }
  }

  const { parsed } = validation

  try {
    return await mutateOperationsStoreCoordinated((draft) => {
      const maxExistingNum = draft.inventory.reduce((max, entry) => {
        const idMatch = entry.assetId.match(/(\d+)$/)
        const codeMatch = entry.assetCode.match(/(\d+)$/)
        const idNum = idMatch ? Number(idMatch[1]) : 0
        const codeNum = codeMatch ? Number(codeMatch[1]) : 0
        return Math.max(max, idNum, codeNum)
      }, 23)
      const nextNum = Math.max(23, draft.nextInventoryAssetSeq ?? 0, maxExistingNum) + 1
      draft.nextInventoryAssetSeq = nextNum
      const assetId = `evtast-${String(nextNum).padStart(4, "0")}`
      const assetCode = `AST-${String(nextNum).padStart(4, "0")}`
      const isSeating = parsed.category === "Furniture"
      const nowIso = new Date().toISOString()

      const newItem: WarehouseInventoryItem = {
        assetId,
        assetCode,
        name: parsed.name,
        category: parsed.category,
        unit: "pieces",
        image: parsed.image,
        recordGeneration: `invgen-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: nowIso,
        ...(parsed.thumbnailFraming
          ? { thumbnailFraming: parsed.thumbnailFraming }
          : {}),
        totalStock: parsed.stock,
        availableStock: parsed.availableStock ?? parsed.stock,
        allocatedStock: 0,
        dispatchedStock: 0,
        damagedCount: 0,
        missingCount: 0,
        reorderThreshold: isSeating ? 30 : 8,
        ...(parsed.description !== undefined ? { description: parsed.description } : {}),
        ...(parsed.height !== undefined ? { height: parsed.height } : {}),
        ...(parsed.width !== undefined ? { width: parsed.width } : {}),
        ...(parsed.weight !== undefined ? { weight: parsed.weight } : {}),
        ...(parsed.material !== undefined ? { material: parsed.material } : {}),
        ...(parsed.color !== undefined ? { color: parsed.color } : {}),
        ...(parsed.primaryVendorId !== undefined
          ? { primaryVendorId: parsed.primaryVendorId }
          : {}),
        ...(parsed.estimatedHoursPerUnitOrSet !== undefined
          ? { estimatedHoursPerUnitOrSet: parsed.estimatedHoursPerUnitOrSet }
          : {}),
        ...(parsed.estimateBasis !== undefined
          ? { estimateBasis: parsed.estimateBasis }
          : {}),
        ...(parsed.defaultSharedShiftMinCrew !== undefined
          ? { defaultSharedShiftMinCrew: parsed.defaultSharedShiftMinCrew }
          : {}),
      }

      draft.inventory.unshift(newItem)
      return { ok: true as const, item: newItem }
    }, {
      rollbackOnStorageFailure: true,
      policy: {
        action: "inventory:item:create",
        allowedRoles: ["Warehouse Operations Manager"],
        unauthorizedMessage: "You no longer have permission to add inventory items.",
      },
    })
  } catch (err) {
    const isQuota =
      err instanceof Error &&
      (err.name === "QuotaExceededError" ||
        err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
        /quota/i.test(err.message))
    return {
      ok: false,
      error: isQuota
        ? "Browser storage is full. Remove or use a smaller photo, then try saving again."
        : "Could not save item to browser storage. Please try again.",
      errors: {},
    }
  }
}

const STOCK_SAVE_ERROR = "Unable to save the stock adjustment. Please try again."
const CONFLICT_ADJUSTMENT_ERROR =
  "This adjustment conflicts with an existing record. Refresh and try again."
const PENDING_RECOVERY_ERROR =
  "This asset has a pending stock adjustment. Please try again later."
const OUTDATED_INVENTORY_ERROR =
  "Stock has changed. Refresh and review the latest quantities."
const CONCURRENT_PROCESSING_ERROR =
  "Inventory is being updated. Please try again shortly."
const PENDING_ROLLBACK_KEY = "lumiere.operations.pendingStockRollback.v1"
const PENDING_ROLLBACKS_V2_KEY = "lumiere.operations.pendingStockRollbacks.v2"

function hashStringDeterministic(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

function computeUpdateItemFingerprint(params: {
  assetId: string
  actorAccountId: number
  expectedTotalStock?: number | null
  expectedAvailableStock?: number | null
  expectedStockRevision?: number | null
  parsed: {
    name: string
    category: string
    description?: string
    height?: string | number
    width?: string | number
    weight?: string | number
    material?: string
    color?: string
    stock: number
    availableStock?: number
    primaryVendorId?: string
    image?: string
    thumbnailFraming?: ThumbnailFraming
    estimatedHoursPerUnitOrSet?: number
    estimateBasis?: string
    defaultSharedShiftMinCrew?: number
  }
  reason: string
}): string {
  const { parsed } = params
  const framing = parsed.image && parsed.thumbnailFraming
    ? JSON.stringify(parsed.thumbnailFraming)
    : ""
  return hashStringDeterministic(
    JSON.stringify([
      "v2",
      "updateWarehouseInventoryItem",
      params.assetId,
      params.actorAccountId,
      params.expectedTotalStock ?? null,
      params.expectedAvailableStock ?? null,
      params.expectedStockRevision ?? null,
      parsed.name,
      parsed.category,
      parsed.description ?? "",
      parsed.height ?? "",
      parsed.width ?? "",
      parsed.weight ?? "",
      parsed.material ?? "",
      parsed.color ?? "",
      parsed.stock,
      parsed.availableStock ?? null,
      parsed.primaryVendorId ?? "",
      parsed.image ? hashStringDeterministic(parsed.image) : "",
      framing,
      parsed.estimatedHoursPerUnitOrSet ?? null,
      parsed.estimateBasis ?? "",
      parsed.defaultSharedShiftMinCrew ?? null,
      params.reason,
    ]),
  )
}

function computeAdjustStockFingerprint(params: {
  assetId: string
  actorAccountId: number
  expectedTotalStock?: number | null
  expectedAvailableStock?: number | null
  expectedStockRevision?: number | null
  newAvailableStock: number
  reason: string
}): string {
  return hashStringDeterministic(
    JSON.stringify([
      "v2",
      "adjustWarehouseInventoryStock",
      params.assetId,
      params.actorAccountId,
      params.expectedTotalStock ?? null,
      params.expectedAvailableStock ?? null,
      params.expectedStockRevision ?? null,
      params.newAvailableStock,
      params.reason,
    ]),
  )
}

type StockTransactionJournal = {
  version: 2
  operationId: string
  operationType?: StockAdjustmentOperationType
  requestFingerprint?: string
  assetId: string
  actorAccountId: number
  actorName: string
  actorEmail: string
  actorRole: "Warehouse Operations Manager"
  previousTotalStock: number
  previousAvailableStock: number
  intendedTotalStock: number
  intendedAvailableStock: number
  previousStockRevision?: number
  expectedStockRevisionAfterWrite?: number
  changedFields: Array<"totalStock" | "availableStock">
  reason: string
  timestamp: string
  status: "pending_write" | "ops_written" | "rollback_pending" | "conflicted"
  isLegacy?: boolean
}

type LegacyPendingStockRollback = {
  adjustmentId: string
  assetId: string
  previousItem: WarehouseInventoryItem
}

let pendingJournalsMemory: StockTransactionJournal[] = []

function normalizePendingJournal(rawParsed: unknown): StockTransactionJournal | null {
  if (!rawParsed || typeof rawParsed !== "object") return null
  const candidate = rawParsed as Partial<StockTransactionJournal & LegacyPendingStockRollback>
  if (candidate.version === 2 && candidate.operationId && candidate.assetId) {
    return candidate as StockTransactionJournal
  }
  if (candidate.adjustmentId && candidate.assetId && candidate.previousItem) {
    const prev = candidate.previousItem
    return {
      version: 2,
      operationId: candidate.adjustmentId,
      assetId: candidate.assetId,
      actorAccountId: 0,
      actorName: "Warehouse Operations Manager",
      actorEmail: "",
      actorRole: "Warehouse Operations Manager",
      previousTotalStock: prev.totalStock,
      previousAvailableStock: prev.availableStock,
      intendedTotalStock: prev.totalStock,
      intendedAvailableStock: prev.availableStock,
      changedFields: ["totalStock", "availableStock"],
      reason: "",
      timestamp: new Date().toISOString(),
      status: "rollback_pending",
      isLegacy: true,
    }
  }
  return null
}

type JournalReadStatus = "valid" | "missing" | "corrupted" | "inaccessible"

function readPendingJournalsWithStatus(): {
  localV2Status: JournalReadStatus
  journals: StockTransactionJournal[]
} {
  const byOpId = new Map<string, StockTransactionJournal>()
  let readFromStorage = false
  let localV2Status: JournalReadStatus = "missing"
  if (typeof window !== "undefined") {
    for (const storage of [window.localStorage, window.sessionStorage]) {
      const isLocal = storage === window.localStorage
      let rawV2: string | null = null
      try {
        rawV2 = storage?.getItem(PENDING_ROLLBACKS_V2_KEY) ?? null
        readFromStorage = true
        if (rawV2 !== null) {
          const parsed = JSON.parse(rawV2)
          if (Array.isArray(parsed)) {
            if (isLocal) localV2Status = "valid"
            for (const item of parsed) {
              const norm = normalizePendingJournal(item)
              if (norm && !byOpId.has(norm.operationId)) {
                byOpId.set(norm.operationId, norm)
              }
            }
          } else if (isLocal) {
            localV2Status = "corrupted"
          }
        }
      } catch {
        if (isLocal) {
          localV2Status = rawV2 !== null ? "corrupted" : "inaccessible"
        }
      }
      try {
        const rawLegacy = storage?.getItem(PENDING_ROLLBACK_KEY)
        if (rawLegacy) {
          const norm = normalizePendingJournal(JSON.parse(rawLegacy))
          if (norm && !byOpId.has(norm.operationId)) {
            byOpId.set(norm.operationId, norm)
          }
        }
      } catch {
        // ignore unreadable legacy marker
      }
    }
  }
  if (!readFromStorage) {
    for (const j of pendingJournalsMemory) {
      byOpId.set(j.operationId, j)
    }
  }
  return { localV2Status, journals: Array.from(byOpId.values()) }
}

function readPendingJournals(): StockTransactionJournal[] {
  return readPendingJournalsWithStatus().journals
}

function persistJournalsList(
  journals: StockTransactionJournal[],
  options?: { requirePersistence?: boolean; allowOverwriteCorrupted?: boolean },
): boolean {
  const serialized = JSON.stringify(journals)
  if (typeof window !== "undefined") {
    if (!options?.allowOverwriteCorrupted) {
      const { localV2Status } = readPendingJournalsWithStatus()
      if (localV2Status === "corrupted" || localV2Status === "inaccessible") {
        return false
      }
    }
    let persisted = false
    try {
      if (journals.length === 0) {
        window.localStorage.removeItem(PENDING_ROLLBACKS_V2_KEY)
      } else {
        window.localStorage.setItem(PENDING_ROLLBACKS_V2_KEY, serialized)
      }
      persisted = true
    } catch {
      if (options?.requirePersistence) {
        return false
      }
    }
    try {
      if (journals.length === 0) {
        window.sessionStorage?.removeItem(PENDING_ROLLBACKS_V2_KEY)
      } else {
        window.sessionStorage?.setItem(PENDING_ROLLBACKS_V2_KEY, serialized)
      }
    } catch {
      // ignore sessionStorage errors
    }
    if (options?.requirePersistence && !persisted) {
      return false
    }
  }
  pendingJournalsMemory = journals
  return true
}

function savePendingRollback(
  marker: StockTransactionJournal,
  options?: { requirePersistence?: boolean },
): boolean {
  const read = readPendingJournalsWithStatus()
  if (read.localV2Status === "corrupted" || read.localV2Status === "inaccessible") {
    return false
  }
  const current = read.journals.filter(
    (j) => j.operationId !== marker.operationId,
  )
  current.push(marker)
  return persistJournalsList(current, options)
}

function clearPendingRollback(operationId?: string) {
  if (!operationId) {
    const read = readPendingJournalsWithStatus()
    if (read.localV2Status === "corrupted" || read.localV2Status === "inaccessible") {
      return
    }
    pendingJournalsMemory = []
    if (typeof window === "undefined") return
    for (const storage of [window.localStorage, window.sessionStorage]) {
      try {
        storage?.removeItem(PENDING_ROLLBACKS_V2_KEY)
        storage?.removeItem(PENDING_ROLLBACK_KEY)
      } catch {
        // ignore
      }
    }
    return
  }
  const read = readPendingJournalsWithStatus()
  if (read.localV2Status === "corrupted" || read.localV2Status === "inaccessible") {
    return
  }
  const remaining = read.journals.filter(
    (j) => j.operationId !== operationId,
  )
  persistJournalsList(remaining)
  if (typeof window !== "undefined") {
    for (const storage of [window.localStorage, window.sessionStorage]) {
      try {
        const rawLegacy = storage?.getItem(PENDING_ROLLBACK_KEY)
        if (rawLegacy) {
          const norm = normalizePendingJournal(JSON.parse(rawLegacy))
          if (norm && norm.operationId === operationId) {
            storage?.removeItem(PENDING_ROLLBACK_KEY)
          }
        }
      } catch {
        // ignore
      }
    }
  }
}

function rollbackStockAdjustment(marker: StockTransactionJournal): boolean {
  try {
    const res = mutateOperationsStore(
      (draft) => {
        const idx = draft.inventory.findIndex(
          (entry) => entry.assetId === marker.assetId,
        )
        const adj = (draft.stockAdjustments ?? []).find(
          (a) => a.id === marker.operationId,
        )
        if (!adj) {
          return { ok: false as const, conflicted: true }
        }
        const intendedTotal = marker.isLegacy ? adj.newTotalStock : marker.intendedTotalStock
        const intendedAvail = marker.isLegacy ? adj.newAvailableStock : marker.intendedAvailableStock
        const totalChangedByUs = marker.isLegacy
          ? adj.previousTotalStock !== adj.newTotalStock
          : marker.changedFields.includes("totalStock")
        const availChangedByUs = marker.isLegacy
          ? adj.previousAvailableStock !== adj.newAvailableStock
          : marker.changedFields.includes("availableStock")

        if (idx !== -1) {
          const current = draft.inventory[idx]
          // Legacy markers or markers lacking revision proof must never auto-reverse stock
          // based solely on matching quantities (prevents 38 -> 37 -> 35 -> 37 false rollback).
          if (marker.isLegacy || marker.expectedStockRevisionAfterWrite === undefined) {
            return { ok: false as const, conflicted: true }
          }
          if (
            current.stockRevision !== undefined &&
            current.stockRevision !== marker.expectedStockRevisionAfterWrite
          ) {
            return { ok: false as const, conflicted: true }
          }
          const totalMatchesIntended =
            !totalChangedByUs || current.totalStock === intendedTotal
          const availMatchesIntended =
            !availChangedByUs || current.availableStock === intendedAvail

          if (!totalMatchesIntended || !availMatchesIntended) {
            return { ok: false as const, conflicted: true }
          }

          const committedStock =
            current.allocatedStock +
            current.dispatchedStock +
            current.damagedCount +
            current.missingCount
          const nextTotal = totalChangedByUs
            ? marker.previousTotalStock
            : current.totalStock
          const nextAvail = availChangedByUs
            ? marker.previousAvailableStock
            : current.availableStock

          if (
            nextTotal < committedStock ||
            nextAvail < 0 ||
            nextAvail > nextTotal - committedStock
          ) {
            return { ok: false as const, conflicted: true }
          }

          // Targeted restoration: only restore stock fields changed by this transaction,
          // preserving any newer name, description, category, vendor, or metadata edits.
          draft.inventory[idx] = {
            ...current,
            ...(totalChangedByUs ? { totalStock: nextTotal } : {}),
            ...(availChangedByUs ? { availableStock: nextAvail } : {}),
          }
        }
        if (Array.isArray(draft.stockAdjustments)) {
          draft.stockAdjustments = draft.stockAdjustments.filter(
            (a) => a.id !== marker.operationId,
          )
        }
        return { ok: true as const, conflicted: false }
      },
      { rollbackOnStorageFailure: true, policy: reconciliationPolicy() },
    )

    if (!res.ok) {
      savePendingRollback({ ...marker, status: "conflicted" })
      return false
    }
    clearPendingRollback(marker.operationId)
    return true
  } catch {
    savePendingRollback({ ...marker, status: "rollback_pending" })
    return false
  }
}

let reconciling = false

export function reconcilePendingStockRollback(targetAssetId?: string): boolean {
  if (reconciling) return true
  const journals = readPendingJournals()
  if (journals.length === 0) return true
  reconciling = true
  try {
    let targetAssetOk = true
    const ops = readOperationsStore()
    const authAudit = getAuthState().audit

    for (const pending of journals) {
      if (targetAssetId && pending.assetId !== targetAssetId) {
        continue
      }
      const adj = (ops.stockAdjustments ?? []).find(
        (a) => a.id === pending.operationId,
      )
      const auditPersisted = authAudit.some(
        (e) =>
          e.operationId === pending.operationId &&
          e.action === "Inventory stock adjusted",
      )

      if (adj && auditPersisted) {
        clearPendingRollback(pending.operationId)
        continue
      }

      const item = ops.inventory.find((i) => i.assetId === pending.assetId)

      if (!adj) {
        if (auditPersisted) {
          savePendingRollback({ ...pending, status: "conflicted" })
          if (!targetAssetId || pending.assetId === targetAssetId) targetAssetOk = false
          continue
        }
        if (pending.isLegacy) {
          const unchanged =
            !item ||
            (item.totalStock === pending.previousTotalStock &&
              item.availableStock === pending.previousAvailableStock)
          if (unchanged) {
            clearPendingRollback(pending.operationId)
          } else {
            savePendingRollback({ ...pending, status: "conflicted" })
            if (!targetAssetId || pending.assetId === targetAssetId) targetAssetOk = false
          }
          continue
        }
        // Journal exists but adjustment record was never written: never reverse unrelated stock movements
        clearPendingRollback(pending.operationId)
        continue
      }

      if (pending.status === "conflicted") {
        if (!targetAssetId || pending.assetId === targetAssetId) targetAssetOk = false
        continue
      }

      const rolledBack = rollbackStockAdjustment(pending)
      if (!rolledBack && (!targetAssetId || pending.assetId === targetAssetId)) {
        targetAssetOk = false
      }
    }
    return targetAssetOk
  } finally {
    reconciling = false
  }
}

function recordStockAdjustmentAudit(
  adjustment: StockAdjustmentRecord,
  actor?: OpsActor,
  requirePersistence = false,
) {
  const actorAccountId = adjustment.adjustedByAccountId ?? resolveOpsAccountId(actor)
  const changes = [
    ...(adjustment.previousTotalStock !== adjustment.newTotalStock
      ? [
        {
          field: "Total stock",
          from: String(adjustment.previousTotalStock),
          to: String(adjustment.newTotalStock),
        },
      ]
      : []),
    ...(adjustment.previousAvailableStock !== adjustment.newAvailableStock
      ? [
        {
          field: "Available stock",
          from: String(adjustment.previousAvailableStock),
          to: String(adjustment.newAvailableStock),
        },
      ]
      : []),
    {
      field: "Reason",
      from: "—",
      to: adjustment.reason,
    },
  ]

  recordWorkflowAudit({
    actor: {
      accountId: actorAccountId ?? null,
      email: adjustment.adjustedByEmail ?? actor?.email ?? null,
      name: adjustment.adjustedByName || actor?.name || "Warehouse Operations Manager",
      role: actor?.role ?? "Warehouse Operations Manager",
    },
    fallbackRole: "Warehouse Operations Manager",
    action: "Inventory stock adjusted",
    target: {
      type: "inventory",
      id: adjustment.assetId,
      label: `${adjustment.assetName} (${adjustment.assetCode})`,
    },
    description: `Adjusted stock for ${adjustment.assetName} (${adjustment.assetId}) [${adjustment.id}]: total ${adjustment.previousTotalStock} → ${adjustment.newTotalStock}, available ${adjustment.previousAvailableStock} → ${adjustment.newAvailableStock}. Reason: ${adjustment.reason}`,
    changes,
    operationId: adjustment.id,
    requirePersistence,
  })
}

export async function reconcilePendingStockRollbackCoordinated(
  targetAssetId?: string,
  context?: StorageLockContext,
): Promise<boolean> {
  return withOperationsAndAuthLocks(
    () => reconcilePendingStockRollback(targetAssetId),
    context,
  )
}

export async function updateWarehouseInventoryItem(
  assetId: string,
  payload: WarehouseInventoryItemInput,
  options?: {
    actor?: OpsActor
    expectedTotalStock?: number
    expectedAvailableStock?: number
    expectedStockRevision?: number
    expectedRecordRevision?: number
    operationId?: string
  },
): Promise<
  | { ok: true; item: WarehouseInventoryItem; adjustment?: StockAdjustmentRecord }
  | { ok: false; error: string; errors: WarehouseInventoryValidationErrors }
> {
  if (options?.operationId) {
    const preAuth = verifyAuthenticatedWarehouseManager(options?.actor)
    if (!preAuth.ok) {
      return { ok: false, error: preAuth.error, errors: {} }
    }
  }

  return withOperationsAndAuthLocks(() => {
    const existingAsset = readOperationsStore().inventory.find(
      (entry) => entry.assetId === assetId,
    )
    const validation = validateWarehouseInventoryItemInput(payload, {
      currentVendorId: existingAsset?.primaryVendorId,
    })
    if (!validation.parsed) {
      const firstError =
        Object.values(validation.errors).find(Boolean) ?? "Check the highlighted fields."
      return { ok: false, error: firstError, errors: validation.errors }
    }

    const { parsed } = validation

    const willChangeStock = Boolean(
      existingAsset &&
      (parsed.stock !== existingAsset.totalStock ||
        (parsed.availableStock !== undefined &&
          parsed.availableStock !== existingAsset.availableStock)),
    )

    let verifiedActor:
      | {
        accountId: number
        name: string
        email: string
        role: "Warehouse Operations Manager"
      }
      | undefined

    if (willChangeStock || options?.operationId) {
      const verification = verifyAuthenticatedWarehouseManager(options?.actor)
      if (!verification.ok) {
        return { ok: false, error: verification.error, errors: {} }
      }
      verifiedActor = verification.actor

      if (!reconcilePendingStockRollback(assetId)) {
        return { ok: false, error: PENDING_RECOVERY_ERROR, errors: {} }
      }
    }

    if (options?.operationId && verifiedActor) {
      const currentStore = readOperationsStore()
      const existingAdj = currentStore.stockAdjustments?.find(
        (a) => a.id === options.operationId,
      )
      const existingAudit = getAuthState().audit.find(
        (e) =>
          e.operationId === options.operationId &&
          e.action === "Inventory stock adjusted",
      )
      if (existingAdj || existingAudit) {
        const opTypeMatches =
          !existingAdj?.operationType ||
          existingAdj.operationType === "updateWarehouseInventoryItem"
        const baselineTotalMatches =
          options?.expectedTotalStock === undefined ||
          options.expectedTotalStock === existingAdj?.previousTotalStock
        const baselineAvailMatches =
          options?.expectedAvailableStock === undefined ||
          options.expectedAvailableStock === existingAdj?.previousAvailableStock
        const baselineRevMatches =
          options?.expectedStockRevision === undefined ||
          existingAdj?.previousStockRevision === undefined ||
          options.expectedStockRevision === existingAdj.previousStockRevision

        const retryFingerprint = computeUpdateItemFingerprint({
          assetId,
          actorAccountId: verifiedActor.accountId,
          expectedTotalStock: options?.expectedTotalStock ?? existingAdj?.previousTotalStock ?? null,
          expectedAvailableStock: options?.expectedAvailableStock ?? existingAdj?.previousAvailableStock ?? null,
          expectedStockRevision: options?.expectedStockRevision ?? existingAdj?.previousStockRevision ?? null,
          parsed,
          reason: (payload.adjustmentReason ?? "").trim(),
        })
        const intendedAvailable =
          parsed.availableStock !== undefined
            ? parsed.availableStock
            : existingAsset
              ? parsed.stock -
              (existingAsset.allocatedStock +
                existingAsset.dispatchedStock +
                existingAsset.damagedCount +
                existingAsset.missingCount)
              : parsed.stock
        const fingerprintMatches = existingAdj?.requestFingerprint
          ? existingAdj.requestFingerprint === retryFingerprint
          : existingAdj?.newTotalStock === parsed.stock &&
            existingAdj?.newAvailableStock === intendedAvailable &&
            existingAdj?.reason.trim() === (payload.adjustmentReason ?? "").trim()
        const matchesExisting =
          Boolean(existingAdj) &&
          Boolean(existingAudit) &&
          opTypeMatches &&
          baselineTotalMatches &&
          baselineAvailMatches &&
          baselineRevMatches &&
          existingAdj!.assetId === assetId &&
          sameAccountId(existingAdj!.adjustedByAccountId, verifiedActor.accountId) &&
          fingerprintMatches
        if (!matchesExisting) {
          return { ok: false, error: CONFLICT_ADJUSTMENT_ERROR, errors: {} }
        }
        if (existingAsset) {
          return { ok: true, item: existingAsset, adjustment: existingAdj }
        }
      }
    }

    const requestFingerprint =
      options?.operationId && verifiedActor && existingAsset
        ? computeUpdateItemFingerprint({
            assetId,
            actorAccountId: verifiedActor.accountId,
            expectedTotalStock: options?.expectedTotalStock ?? existingAsset.totalStock,
            expectedAvailableStock: options?.expectedAvailableStock ?? existingAsset.availableStock,
            expectedStockRevision: options?.expectedStockRevision ?? existingAsset.stockRevision ?? 0,
            parsed,
            reason: (payload.adjustmentReason ?? "").trim(),
          })
        : undefined

    let rollbackMarker: StockTransactionJournal | null = null

    try {
      const result = mutateOperationsStore((draft) => {
        const idx = draft.inventory.findIndex((entry) => entry.assetId === assetId)
      if (idx === -1) {
        return {
          ok: false as const,
          error: "Asset could not be found in inventory.",
          errors: {},
        }
      }
      const existing = draft.inventory[idx]
      if (
        (options?.expectedRecordRevision !== undefined &&
          (existing.recordRevision ?? 0) !== options.expectedRecordRevision) ||
        (options?.expectedTotalStock !== undefined &&
          existing.totalStock !== options.expectedTotalStock) ||
        (options?.expectedAvailableStock !== undefined &&
          existing.availableStock !== options.expectedAvailableStock) ||
        (options?.expectedStockRevision !== undefined &&
          existing.stockRevision !== undefined &&
          existing.stockRevision !== options.expectedStockRevision)
      ) {
        return {
          ok: false as const,
          error: OUTDATED_INVENTORY_ERROR,
          errors: {},
        }
      }

      const isSeating = parsed.category === "Furniture"
      const committedStock =
        existing.allocatedStock +
        existing.dispatchedStock +
        existing.damagedCount +
        existing.missingCount

      if (parsed.stock < committedStock) {
        return {
          ok: false as const,
          error: `Total stock cannot be less than ${committedStock} (allocated: ${existing.allocatedStock}, dispatched: ${existing.dispatchedStock}, damaged: ${existing.damagedCount}, missing: ${existing.missingCount}).`,
          errors: {
            stock: `Total stock must be at least ${committedStock} to cover allocated (${existing.allocatedStock}), dispatched (${existing.dispatchedStock}), damaged (${existing.damagedCount}), and missing (${existing.missingCount}) units.`,
          },
        }
      }

      const maxAvailable = parsed.stock - committedStock
      const nextAvailable =
        parsed.availableStock !== undefined ? parsed.availableStock : maxAvailable

      if (nextAvailable > maxAvailable) {
        return {
          ok: false as const,
          error:
            committedStock > 0
              ? `Available stock cannot exceed ${maxAvailable} (${committedStock} units are allocated, dispatched, damaged, or missing).`
              : "Available stock cannot exceed total stock.",
          errors: {
            availableStock:
              committedStock > 0
                ? `Available stock cannot exceed ${maxAvailable} (${committedStock} units are allocated, dispatched, damaged, or missing).`
                : "Available stock cannot exceed total stock.",
          },
        }
      }

      const totalDelta = parsed.stock - existing.totalStock
      const availableDelta = nextAvailable - existing.availableStock
      const totalChanged = totalDelta !== 0
      const availableChanged = availableDelta !== 0
      const stockChanged = totalChanged || availableChanged

      let adjustment: StockAdjustmentRecord | undefined
      if (stockChanged) {
        const verification = verifiedActor
          ? { ok: true as const, actor: verifiedActor }
          : verifyAuthenticatedWarehouseManager(options?.actor)
        if (!verification.ok) {
          return {
            ok: false as const,
            error: verification.error,
            errors: {},
          }
        }
        verifiedActor = verification.actor

        const reason = (payload.adjustmentReason ?? "").trim()
        if (!reason) {
          return {
            ok: false as const,
            error: "Enter a reason for the stock adjustment.",
            errors: {
              adjustmentReason: "Enter a reason for the stock adjustment.",
            },
          }
        }
        const adjustmentType: StockAdjustmentType =
          totalChanged && availableChanged
            ? "Total & available stock"
            : totalChanged
              ? "Total stock"
              : "Available stock"
        const adjustmentId =
          options?.operationId ||
          `ADJ-${Date.now().toString(36).toUpperCase()}-${(draft.stockAdjustments?.length ?? 0) + 1}`
        const changedFields: Array<"totalStock" | "availableStock"> = [
          ...(totalChanged ? (["totalStock"] as const) : []),
          ...(availableChanged ? (["availableStock"] as const) : []),
        ]
        const nowIso = new Date().toISOString()
        const prevRev = existing.stockRevision ?? 0
        const journal: StockTransactionJournal = {
          version: 2,
          operationId: adjustmentId,
          operationType: "updateWarehouseInventoryItem",
          requestFingerprint,
          assetId: existing.assetId,
          actorAccountId: verification.actor.accountId,
          actorName: verification.actor.name,
          actorEmail: verification.actor.email,
          actorRole: verification.actor.role,
          previousTotalStock: existing.totalStock,
          previousAvailableStock: existing.availableStock,
          intendedTotalStock: parsed.stock,
          intendedAvailableStock: nextAvailable,
          previousStockRevision: prevRev,
          expectedStockRevisionAfterWrite: prevRev + 1,
          changedFields,
          reason,
          timestamp: nowIso,
          status: "pending_write",
        }
        // Durably persist write-ahead recovery journal BEFORE mutating business data
        if (!savePendingRollback(journal, { requirePersistence: true })) {
          return {
            ok: false as const,
            error: STOCK_SAVE_ERROR,
            errors: {},
          }
        }
        rollbackMarker = journal

        adjustment = {
          id: adjustmentId,
          operationType: "updateWarehouseInventoryItem",
          requestFingerprint,
          previousStockRevision: prevRev,
          assetId: existing.assetId,
          assetCode: existing.assetCode,
          assetName: existing.name,
          previousTotalStock: existing.totalStock,
          newTotalStock: parsed.stock,
          previousAvailableStock: existing.availableStock,
          newAvailableStock: nextAvailable,
          delta: availableChanged ? availableDelta : totalDelta,
          totalDelta,
          availableDelta,
          adjustmentType,
          reason,
          adjustedByAccountId: resolveOpsAccountId(verification.actor),
          adjustedByName: verification.actor.name,
          adjustedByEmail: verification.actor.email,
          adjustedAt: nowIso,
        }
      }

      const updated: WarehouseInventoryItem = {
        ...existing,
        name: parsed.name,
        category: parsed.category,
        image: parsed.image,
        thumbnailFraming: parsed.image ? parsed.thumbnailFraming : undefined,
        totalStock: parsed.stock,
        availableStock: nextAvailable,
        reorderThreshold: isSeating ? 30 : existing.reorderThreshold,
        description: parsed.description,
        height: parsed.height,
        width: parsed.width,
        weight: parsed.weight,
        material: parsed.material,
        color: parsed.color,
        primaryVendorId: parsed.primaryVendorId,
        estimatedHoursPerUnitOrSet: parsed.estimatedHoursPerUnitOrSet,
        estimateBasis: parsed.estimateBasis,
        defaultSharedShiftMinCrew: parsed.defaultSharedShiftMinCrew,
      }
      draft.inventory[idx] = updated
      if (adjustment) {
        draft.stockAdjustments = [adjustment, ...(draft.stockAdjustments ?? [])]
      }
      return { ok: true as const, item: updated, adjustment }
    }, { rollbackOnStorageFailure: true, policy: operationPolicy("inventory:item:update", "warehouse", "update inventory item", options?.actor) })

    if (!result.ok && rollbackMarker) {
      clearPendingRollback((rollbackMarker as StockTransactionJournal).operationId)
    }

    if (result.ok && result.adjustment) {
      const activeJournal = rollbackMarker as StockTransactionJournal | null
      if (activeJournal) {
        savePendingRollback({ ...activeJournal, status: "ops_written" })
      }
      try {
        recordStockAdjustmentAudit(result.adjustment, verifiedActor, true)
        const persistedOps = readOperationsStore()
        const adjVerified = (persistedOps.stockAdjustments ?? []).some(
          (a) => a.id === result.adjustment!.id && a.assetId === assetId,
        )
        const auditVerified = getAuthState().audit.some(
          (e) =>
            e.operationId === result.adjustment!.id &&
            e.action === "Inventory stock adjusted",
        )
        if (!adjVerified || !auditVerified) {
          throw new Error("Transaction verification failed.")
        }
        clearPendingRollback(activeJournal?.operationId)
      } catch {
        if (activeJournal) rollbackStockAdjustment(activeJournal)
        return { ok: false, error: STOCK_SAVE_ERROR, errors: {} }
      }
    }
    return result
  } catch (err) {
    if (rollbackMarker) {
      clearPendingRollback((rollbackMarker as StockTransactionJournal).operationId)
    }
    const isQuota =
      err instanceof Error &&
      (err.name === "QuotaExceededError" ||
        err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
        /quota/i.test(err.message))
    return {
      ok: false,
      error: isQuota
        ? "Browser storage is full. Remove or use a smaller photo, then try saving again."
        : STOCK_SAVE_ERROR,
      errors: {},
    }
  }
  })
}

export type InventoryDeletionEvaluation = {
  canDelete: boolean
  reason?: string
}

/**
 * Evaluates whether an inventory asset can be safely deleted.
 * Blocks deletion when active allocations, dispatch/loading activity,
 * unresolved damaged/missing counts, open deficits, pending acquisitions,
 * or active event orders reference the asset. Historical records are preserved.
 */
export function evaluateWarehouseInventoryDeletion(
  state: OperationsStoreState,
  assetId: string,
): InventoryDeletionEvaluation {
  const existing = state.inventory.find((entry) => entry.assetId === assetId)
  if (!existing) {
    return { canDelete: false, reason: "Asset could not be found in inventory." }
  }

  const activeOrders = state.orderRequests.filter((o) => !o.warehouseClosed)
  const hasOrderAlloc = activeOrders.some((o) =>
    o.stockLines.some((s) => s.assetId === assetId && s.allocatedQty > 0),
  )
  if (existing.allocatedStock > 0 || hasOrderAlloc) {
    return {
      canDelete: false,
      reason: `Cannot delete ${existing.name}: active stock allocations exist (${existing.allocatedStock} allocated unit(s)).`,
    }
  }

  const hasOrderDispatch = activeOrders.some((o) =>
    o.stockLines.some(
      (s) =>
        s.assetId === assetId &&
        (s.loadedQty > 0 || s.releasedForLoadQty > 0),
    ),
  )
  const hasBatchDispatch = activeOrders.some((o) =>
    (o.dispatchBatches ?? []).some(
      (b) =>
        (b.stage === "Loaded" ||
          b.stage === "In Transit" ||
          b.stage === "Delivered" ||
          Boolean(b.departedAt)) &&
        b.items.some(
          (it) => it.assetId === assetId && (it.plannedQty > 0 || it.actualQty > 0),
        ),
    ),
  )
  if (existing.dispatchedStock > 0 || hasOrderDispatch || hasBatchDispatch) {
    return {
      canDelete: false,
      reason: `Cannot delete ${existing.name}: active loading or dispatch activity exists (${existing.dispatchedStock} dispatched unit(s)).`,
    }
  }

  if (existing.damagedCount > 0 || existing.missingCount > 0) {
    return {
      canDelete: false,
      reason: `Cannot delete ${existing.name}: unresolved damaged (${existing.damagedCount}) or missing (${existing.missingCount}) units remain.`,
    }
  }

  const openDeficits = state.deficitQueue.filter(
    (d) => d.assetId === assetId && d.status !== "Fulfilled",
  )
  if (openDeficits.length > 0) {
    return {
      canDelete: false,
      reason: `Cannot delete ${existing.name}: ${openDeficits.length} open replenishment deficit(s) reference this asset.`,
    }
  }

  const pendingAcqs = state.acquisitions.filter(
    (a) => a.assetId === assetId && a.status !== "Received & Stocked",
  )
  if (pendingAcqs.length > 0) {
    return {
      canDelete: false,
      reason: `Cannot delete ${existing.name}: ${pendingAcqs.length} pending acquisition order(s) reference this asset.`,
    }
  }

  const referencingOrders = activeOrders.filter((o) =>
    o.stockLines.some(
      (s) => s.assetId === assetId && s.approvedRequestedQty > 0,
    ),
  )
  if (referencingOrders.length > 0) {
    return {
      canDelete: false,
      reason: `Cannot delete ${existing.name}: ${referencingOrders.length} active event order(s) reference this asset.`,
    }
  }

  return { canDelete: true }
}

/**
 * Deletes an inventory asset after rechecking active allocations, dispatch
 * activity, open deficits, pending acquisitions, and active event references.
 * Preserves historical records and returns an error if storage fails.
 */
export async function deleteWarehouseInventoryItem(
  assetId: string,
  openedRevision?: number,
): Promise<{ ok: true; item: WarehouseInventoryItem } | { ok: false; error: string }> {
  const snapshot = readOperationsStore().inventory.find((entry) => entry.assetId === assetId)
  if (!snapshot) return { ok: false, error: "Asset could not be found in inventory." }
  const expectedGeneration = snapshot.recordGeneration ?? `invgen-legacy-${assetId}`
  const expectedRevision = openedRevision ?? snapshot.recordRevision ?? 0
  const expectedStockRevision = snapshot?.stockRevision ?? 0
  const expectedAllocatedStock = snapshot?.allocatedStock ?? 0

  try {
    return await mutateOperationsStoreCoordinated((draft) => {
      const idx = draft.inventory.findIndex((entry) => entry.assetId === assetId)
      if (idx === -1) {
        return {
          ok: false as const,
          error: "This record has already been deleted.",
          superseded: true,
        }
      }
      const existing = draft.inventory[idx]
      const currentGen = existing.recordGeneration ?? `invgen-legacy-${assetId}`
      if (expectedGeneration && currentGen !== expectedGeneration) {
        return {
          ok: false as const,
          error: "This record has been replaced. Review the latest information.",
          superseded: true,
        }
      }
      if (
        (existing.recordRevision ?? 0) !== expectedRevision ||
        (existing.stockRevision ?? 0) !== expectedStockRevision ||
        existing.allocatedStock !== expectedAllocatedStock
      ) {
        return {
          ok: false as const,
          error: "This record has changed. Review it before trying again.",
          superseded: true,
        }
      }

      const check = evaluateWarehouseInventoryDeletion(draft, assetId)
      if (!check.canDelete) {
        return {
          ok: false as const,
          error: check.reason || "Asset cannot be deleted while active references exist.",
        }
      }

      const [removed] = draft.inventory.splice(idx, 1)
      return { ok: true as const, item: removed }
    }, {
      policy: {
        action: "inventory:item:delete",
        allowedRoles: ["Warehouse Operations Manager"],
        unauthorizedMessage: "You no longer have permission to delete inventory items.",
      },
    })
  } catch (err) {
    const isQuota =
      err instanceof Error &&
      (err.name === "QuotaExceededError" ||
        err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
        /quota/i.test(err.message))
    return {
      ok: false,
      error: isQuota
        ? "Browser storage is full. Could not save deletion."
        : "Could not delete asset in browser storage. Please try again.",
    }
  }
}

export const GENERAL_STOCKROOM_EVENT_ID = "general-stockroom"
export const GENERAL_STOCKROOM_EVENT_TITLE = "General Stockroom"

function applyCreateReplenishmentRequest(
  draft: OperationsStoreState,
  actor: OpsActor,
  payload: {
    eventId?: string
    assetId: string
    quantity: number
    unitCost?: number
    preferredVendorId?: string
    urgency?: "Standard" | "High" | "Critical"
    triggerSource?: "Manual Request" | "Auto-Threshold"
    neededByDate?: string
    notes?: string
  },
  qty: number,
  cleanNeededBy?: string,
): { ok: true; deficit: DeficitQueueEntry } | { ok: false; error: string } {
  const inv = draft.inventory.find((i) => i.assetId === payload.assetId)
  if (!inv) return { ok: false, error: "Inventory asset not found." }

  const isGeneral =
    !payload.eventId || payload.eventId === GENERAL_STOCKROOM_EVENT_ID
  const order = !isGeneral
    ? draft.orderRequests.find((o) => o.eventId === payload.eventId)
    : undefined
  if (!isGeneral && !order) {
    return { ok: false, error: "Selected event could not be found." }
  }

  const targetEventId = order ? order.eventId : GENERAL_STOCKROOM_EVENT_ID
  const targetEventTitle = order ? order.eventTitle : GENERAL_STOCKROOM_EVENT_TITLE

  const existingOpen = draft.deficitQueue.find(
    (d) =>
      d.eventId === targetEventId &&
      d.assetId === inv.assetId &&
      d.status !== "Fulfilled",
  )
  if (existingOpen) {
    return {
      ok: false,
      error: `An active replenishment/deficit entry already exists for ${inv.name} under ${targetEventTitle}.`,
    }
  }

  const now = new Date().toISOString()
  const cleanCost =
    payload.unitCost !== undefined &&
      Number.isFinite(Number(payload.unitCost)) &&
      Number(payload.unitCost) > 0
      ? Number(payload.unitCost)
      : undefined

  const cleanVendorId = payload.preferredVendorId?.trim() || undefined
  if (cleanVendorId) {
    const vendor = (draft.vendors ?? []).find((v) => v.id === cleanVendorId)
    if (
      !vendor ||
      vendor.status !== "Active" ||
      Boolean(vendor.archivedAt) ||
      vendor.vendorType === "Rental Asset"
    ) {
      return { ok: false, error: "Selected supplier is not eligible." }
    }
  }

  const deficit: DeficitQueueEntry = {
    id: `DEF-REP-${Date.now().toString().slice(-5)}-${draft.deficitQueue.length + 1}`,
    eventId: targetEventId,
    eventTitle: targetEventTitle,
    ...(isGeneral ? { isGeneralStockroom: true } : {}),
    assetId: inv.assetId,
    assetCode: inv.assetCode,
    assetName: inv.name,
    category: inv.category,
    shortageQty: qty,
    initialShortageQty: qty,
    requiredQty: inv.availableStock + qty,
    triggerSource: payload.triggerSource ?? "Manual Request",
    ...(cleanCost !== undefined ? { unitCost: cleanCost } : {}),
    ...(cleanVendorId ? { preferredVendorId: cleanVendorId } : {}),
    ...(cleanNeededBy ? { neededByDate: cleanNeededBy } : {}),
    ...(payload.notes?.trim() ? { notes: payload.notes.trim() } : {}),
    createdByName: actor.name,
    urgency: payload.urgency ?? "Standard",
    status: "Open",
    createdAt: now,
  }

  draft.deficitQueue.unshift(deficit)
  return { ok: true, deficit }
}

function isAccountAuthorizedForWarehouseManager(
  ownerAccountId: number | null,
  fallbackActor?: OpsActor,
): boolean {
  const accounts = getAuthState().accounts
  if (ownerAccountId !== null) {
    const acc = accounts.find((a) => String(a.id) === String(ownerAccountId))
    return Boolean(acc && acc.status === "Active" && acc.role === "Warehouse Operations Manager")
  }
  return fallbackActor?.role === "Warehouse Operations Manager"
}

function validateReplenishmentSubmission(
  payload: unknown,
  explicitQty?: unknown,
  explicitCleanNeededBy?: unknown,
):
  | {
      ok: true
      payload: Parameters<typeof createReplenishmentRequest>[1]
      qty: number
      cleanNeededBy?: string
    }
  | { ok: false; error: string } {
  if (!payload || typeof payload !== "object") {
    return { ok: false, error: "Invalid replenishment request payload." }
  }
  const p = payload as Parameters<typeof createReplenishmentRequest>[1]
  if (typeof p.assetId !== "string" || !p.assetId.trim()) {
    return { ok: false, error: "Inventory asset not found." }
  }
  const rawQuantity = explicitQty !== undefined ? explicitQty : p.quantity
  if (
    typeof rawQuantity !== "number" ||
    !Number.isFinite(rawQuantity) ||
    !Number.isInteger(rawQuantity) ||
    rawQuantity < 1
  ) {
    return { ok: false, error: "Request quantity must be a positive whole number." }
  }
  if (
    explicitQty !== undefined &&
    (typeof p.quantity !== "number" ||
      !Number.isFinite(p.quantity) ||
      !Number.isInteger(p.quantity) ||
      p.quantity < 1 ||
      p.quantity !== explicitQty)
  ) {
    return { ok: false, error: "Request quantity is invalid or mismatched." }
  }
  const rawNeeded =
    explicitCleanNeededBy !== undefined ? explicitCleanNeededBy : p.neededByDate
  const cleanNeededBy =
    typeof rawNeeded === "string" && rawNeeded.trim() ? rawNeeded.trim() : undefined
  if (rawNeeded !== undefined && typeof rawNeeded !== "string") {
    return { ok: false, error: "Enter a valid needed-by date (YYYY-MM-DD)." }
  }
  if (cleanNeededBy) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanNeededBy)) {
      return { ok: false, error: "Enter a valid needed-by date (YYYY-MM-DD)." }
    }
    const [year, month, day] = cleanNeededBy.split("-").map(Number)
    const parsed = new Date(Date.UTC(year, month - 1, day))
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return { ok: false, error: "Enter a valid needed-by date (YYYY-MM-DD)." }
    }
    const todayManila = getManilaNowParts().dateKey
    if (cleanNeededBy < todayManila) {
      return { ok: false, error: "Needed-by date cannot be in the past." }
    }
  }
  return { ok: true, payload: p, qty: rawQuantity, cleanNeededBy }
}

registerDurableOperationHandler(
  "createReplenishmentRequest",
  (draft, rawPayload, ownerAccountId) => {
    if (!rawPayload || typeof rawPayload !== "object") {
      return { ok: false, error: "Invalid replenishment recovery payload." }
    }
    const p = rawPayload as {
      payloadVersion?: unknown
      actor?: OpsActor
      payload?: unknown
      qty?: unknown
      cleanNeededBy?: unknown
    }
    if (p.payloadVersion !== undefined && p.payloadVersion !== 1) {
      return { ok: false, error: "Unsupported replenishment recovery payload version." }
    }
    const authCheck = authorizeWarehouseManagerRetry(
      ownerAccountId,
      ownerAccountId,
      p.actor,
      "You no longer have permission to submit replenishment requests.",
    )
    if (!authCheck.ok) {
      return authCheck
    }
    if (!p.actor || typeof p.actor !== "object" || typeof p.actor.name !== "string") {
      return { ok: false, error: "Invalid replenishment actor information." }
    }
    const validated = validateReplenishmentSubmission(p.payload, p.qty, p.cleanNeededBy)
    if (!validated.ok) {
      return validated
    }
    return applyCreateReplenishmentRequest(
      draft,
      p.actor,
      validated.payload,
      validated.qty,
      validated.cleanNeededBy,
    )
  },
)

export async function createReplenishmentRequest(
  actor: OpsActor,
  payload: {
    operationId?: string
    eventId?: string
    assetId: string
    quantity: number
    unitCost?: number
    preferredVendorId?: string
    urgency?: "Standard" | "High" | "Critical"
    triggerSource?: "Manual Request" | "Auto-Threshold"
    neededByDate?: string
    notes?: string
  },
): Promise<{ ok: true; deficit: DeficitQueueEntry } | { ok: false; error: string }> {
  if (actor.role !== "Warehouse Operations Manager") {
    return {
      ok: false,
      error: "Only Warehouse Operations Managers can add replenishment requests.",
    }
  }
  const validated = validateReplenishmentSubmission(payload)
  if (!validated.ok) {
    return validated
  }
  const { qty, cleanNeededBy } = validated

  const ownerAccountId = resolveOpsAccountId(actor) ?? null
  return mutateOperationsStoreCoordinated(
    (draft) => applyCreateReplenishmentRequest(draft, actor, payload, qty, cleanNeededBy),
    {
      operationId: payload.operationId,
      policy: {
        action: "replenishment:create",
        allowedRoles: ["Warehouse Operations Manager"],
        expectedOwnerAccountId: ownerAccountId,
        unauthorizedMessage: "You no longer have permission to submit replenishment requests.",
      },
      recovery: {
        operationId: payload.operationId,
        opType: "createReplenishmentRequest",
        payload: { payloadVersion: 1, actor, payload, qty, cleanNeededBy },
        ownerAccountId,
      },
    },
  )
}

/**
 * Computes the pending (ordered but not yet received) quantity attributed to a specific deficit
 * across all open AcquisitionOrders. For consolidated multi-deficit orders, pending quantity is
 * attributed in linked deficit order up to each deficit's remaining shortageQty.
 */
export function getPendingOrderedQtyForDeficit(
  state: Pick<OperationsStoreState, "acquisitions" | "deficitQueue">,
  deficitId: string,
): number {
  let covered = 0
  for (const acq of state.acquisitions) {
    if (acq.status === "Received & Stocked") continue
    const alreadyRec = acq.receivedQty ?? 0
    let remOrderQty = Math.max(0, acq.quantity - alreadyRec)
    if (remOrderQty <= 0) continue

    const linkedIds = Array.from(
      new Set([
        ...(acq.deficitId ? [acq.deficitId] : []),
        ...(acq.deficitIds ?? []),
      ]),
    )
    if (!linkedIds.includes(deficitId)) continue

    if (linkedIds.length === 1) {
      covered += remOrderQty
      continue
    }

    for (const id of linkedIds) {
      if (remOrderQty <= 0) break
      const d = state.deficitQueue.find((entry) => entry.id === id)
      const cap = Math.max(0, d?.shortageQty ?? remOrderQty)
      const share = Math.min(cap, remOrderQty)
      if (id === deficitId) {
        covered += share
        break
      }
      remOrderQty -= share
    }
  }
  return covered
}

function syncLinkedDeficitsAfterStockPosting(
  draft: OperationsStoreState,
  linkedDefs: DeficitQueueEntry[],
  assetId: string,
  receivedDelta: number,
  now: string,
) {
  let remainingGeneralDelta = receivedDelta
  for (const def of linkedDefs) {
    if (def.initialShortageQty === undefined) {
      def.initialShortageQty = def.shortageQty
    }
    const isGeneral =
      Boolean(def.isGeneralStockroom) || def.eventId === GENERAL_STOCKROOM_EVENT_ID
    const order = !isGeneral
      ? draft.orderRequests.find((o) => o.eventId === def.eventId)
      : undefined
    if (order && !canUpdateManifestBeforeDeparture(order)) {
      continue
    }
    const line = order?.stockLines.find((s) => s.assetId === assetId)

    if (line) {
      def.shortageQty = Math.max(0, line.deficitQty)
    } else {
      const applied = Math.min(def.shortageQty, remainingGeneralDelta)
      def.shortageQty = Math.max(0, def.shortageQty - applied)
      remainingGeneralDelta = Math.max(0, remainingGeneralDelta - applied)
    }

    if (def.shortageQty <= 0) {
      def.shortageQty = 0
      def.status = "Fulfilled"
      def.resolvedAt = now
    } else {
      const stillPending = getPendingOrderedQtyForDeficit(draft, def.id)
      def.status = stillPending > 0 ? "In Acquisition" : "Open"
    }
  }
}

/**
 * Deficit Queue & Asset Acquisition:
 * Creates an acquisition order from deficit entries or directly for inventory replenishment,
 * and when confirmed received, adds the received quantity to Warehouse Inventory and updates deficits/allocations.
 */
export async function createAcquisitionOrder(payload: {
  operationId?: string
  deficitId?: string
  deficitIds?: string[]
  reportId?: string
  eventId?: string
  vendorId?: string
  poNumber?: string
  assetId: string
  supplierName: string
  quantity: number
  unitCost: number
  actorName: string
  receiveImmediately?: boolean
  notes?: string
}): Promise<{ ok: true; order: AcquisitionOrder; alreadyProcessed?: boolean } | { ok: false; error: string }> {
  return mutateOperationsStoreCoordinated((draft) => {
    const qty = Math.floor(Number(payload.quantity))
    if (!Number.isFinite(qty) || qty < 1) {
      return { ok: false, error: "Quantity must be at least 1." }
    }

    const opId = payload.operationId?.trim()
    if (opId) {
      const existingByOp = draft.acquisitions.find((a) => a.operationId === opId)
      if (existingByOp) {
        if (existingByOp.assetId === payload.assetId && existingByOp.quantity === qty) {
          return { ok: true, order: existingByOp, alreadyProcessed: true }
        }
        return {
          ok: false,
          error: `Acquisition operation ${opId} was already submitted with different asset or quantity (${existingByOp.assetName} × ${existingByOp.quantity}).`,
        }
      }
    }

    const inv = draft.inventory.find((i) => i.assetId === payload.assetId)
    if (!inv) return { ok: false, error: "Inventory asset not found." }

    let resolvedSupplierName = payload.supplierName.trim()
    let resolvedVendorId = payload.vendorId?.trim() || undefined
    if (resolvedVendorId) {
      const vendor = (draft.vendors ?? []).find((v) => v.id === resolvedVendorId)
      if (!vendor) {
        return { ok: false, error: "Selected vendor could not be found." }
      }
      if (vendor.status !== "Active") {
        return {
          ok: false,
          error: `Vendor "${vendor.name}" is ${vendor.status} and cannot be used for new orders.`,
        }
      }
      resolvedSupplierName = vendor.name
    }

    const requestedDeficitIds = Array.from(
      new Set([
        ...(payload.deficitId ? [payload.deficitId] : []),
        ...(payload.deficitIds ?? []),
      ]),
    )
    const linkedDeficits = requestedDeficitIds
      .map((id) => draft.deficitQueue.find((d) => d.id === id))
      .filter((d): d is DeficitQueueEntry => Boolean(d))

    // Prevent duplicate purchasing for already-fulfilled or already-fully-covered deficits,
    // while allowing additional orders when a prior order only covered part of the shortage.
    for (const def of linkedDeficits) {
      if (def.status === "Fulfilled" || def.shortageQty <= 0) {
        return {
          ok: false,
          error: `Deficit ${def.id} (${def.assetName}) is already fulfilled.`,
        }
      }
      const pendingCovered = getPendingOrderedQtyForDeficit(draft, def.id)
      if (pendingCovered >= def.shortageQty) {
        const pendingOrderForDeficit = draft.acquisitions.find(
          (a) =>
            a.status !== "Received & Stocked" &&
            Math.max(0, a.quantity - (a.receivedQty ?? 0)) > 0 &&
            (a.deficitId === def.id || a.deficitIds?.includes(def.id)),
        )
        return {
          ok: false,
          error: `An open acquisition order (${pendingOrderForDeficit?.id ?? "pending"}) already covers ${def.assetName} for ${def.eventTitle}.`,
        }
      }
    }

    const primaryDeficit = linkedDeficits[0]
    const cleanReportId = payload.reportId?.trim() || primaryDeficit?.reportId || undefined
    const now = new Date().toISOString()
    const recQty = payload.receiveImmediately ? qty : 0
    const cleanNotes = payload.notes?.trim() || undefined
    const acq: AcquisitionOrder = {
      id: `ACQ-${Date.now().toString().slice(-5)}-${draft.acquisitions.length + 1}`,
      ...(opId ? { operationId: opId } : {}),
      ...(primaryDeficit ? { deficitId: primaryDeficit.id } : {}),
      ...(linkedDeficits.length > 0
        ? { deficitIds: linkedDeficits.map((d) => d.id) }
        : {}),
      ...(cleanReportId ? { reportId: cleanReportId } : {}),
      ...(resolvedVendorId ? { vendorId: resolvedVendorId } : {}),
      ...(payload.poNumber?.trim() ? { poNumber: payload.poNumber.trim() } : {}),
      eventId: primaryDeficit?.eventId ?? payload.eventId,
      eventTitle:
        linkedDeficits.length > 1
          ? `Consolidated (${linkedDeficits.length} requests)`
          : cleanReportId && (!payload.eventId || payload.eventId === GENERAL_STOCKROOM_EVENT_ID)
            ? "Replacement for damage report"
            : primaryDeficit?.eventTitle,
      assetId: inv.assetId,
      assetCode: inv.assetCode,
      assetName: inv.name,
      supplierName: resolvedSupplierName,
      quantity: qty,
      receivedQty: recQty,
      ...(payload.receiveImmediately ? { postedToInventoryQty: qty } : { postedToInventoryQty: 0 }),
      unitCost: Math.max(0, Number(payload.unitCost) || 0),
      status: payload.receiveImmediately ? "Received & Stocked" : "Ordered",
      orderedByName: payload.actorName,
      createdAt: now,
      ...(cleanNotes ? { notes: cleanNotes } : {}),
      receivedAt: payload.receiveImmediately ? now : undefined,
      ...(payload.receiveImmediately
        ? {
          receiptHistory: [
            {
              id: opId ? `RCP-${opId}` : `RCP-${Date.now().toString().slice(-5)}`,
              qty,
              receivedAt: now,
              receivedByName: payload.actorName,
              notes: cleanNotes || "Immediate receipt on order placement",
              postedToInventory: true,
              postedAt: now,
            },
          ],
        }
        : {}),
    }

    draft.acquisitions.unshift(acq)

    if (!payload.receiveImmediately) {
      for (const def of linkedDeficits) {
        if (def.initialShortageQty === undefined) {
          def.initialShortageQty = def.shortageQty
        }
        def.status = "In Acquisition"
      }
    }

    if (payload.receiveImmediately) {
      inv.totalStock += qty
      inv.availableStock += qty

      const affectedEventIds = new Set(
        [
          acq.eventId,
          ...linkedDeficits.map((d) => d.eventId),
        ].filter((id): id is string => Boolean(id && id !== GENERAL_STOCKROOM_EVENT_ID)),
      )
      for (const evtId of affectedEventIds) {
        const order = draft.orderRequests.find((o) => o.eventId === evtId)
        if (!order || !canUpdateManifestBeforeDeparture(order)) continue
        const line = order.stockLines.find((s) => s.assetId === acq.assetId)
        if (line && line.deficitQty > 0 && inv.availableStock > 0) {
          const addAlloc = Math.min(line.deficitQty, inv.availableStock)
          line.allocatedQty += addAlloc
          line.deficitQty = Math.max(
            0,
            line.approvedRequestedQty - line.allocatedQty,
          )
          inv.allocatedStock += addAlloc
          inv.availableStock = Math.max(0, inv.availableStock - addAlloc)
          const prevReleased = line.releasedForLoadQty
          line.requiresWarehouseRelease = false
          line.releasedForLoadQty = line.allocatedQty
          order.manifestPrepared = true
          order.manifestPreparedAt = order.manifestPreparedAt || now
          order.manifestPreparedBy =
            order.manifestPreparedBy || "Warehouse Replenishment"
          if (prevReleased !== line.releasedForLoadQty && order.loadingChecklist) {
            archiveAndInvalidateLoadingChecklist(
              order,
              "Loading checklist invalidated by replenishment stock release.",
            )
          }
        }
      }

      syncLinkedDeficitsAfterStockPosting(draft, linkedDeficits, acq.assetId, qty, now)
    }

    return { ok: true, order: acq }
  }, { policy: operationPolicy("acquisition:order", "warehouse", "create acquisition order") })
}

export async function receiveAcquisitionOrder(
  acquisitionId: string,
  options?: { receiveQty?: number; receiptId?: string; actorName?: string; notes?: string },
): Promise<
  | { ok: true; addedQty: number; alreadyReceived?: boolean; status: AcquisitionOrder["status"] }
  | { ok: false; error: string }
> {
  return mutateOperationsStoreCoordinated((draft) => {
    const acq = draft.acquisitions.find((a) => a.id === acquisitionId)
    if (!acq) return { ok: false, error: "Acquisition order not found." }

    const alreadyReceived = acq.receivedQty ?? (acq.status === "Received & Stocked" ? acq.quantity : 0)
    const remaining = Math.max(0, acq.quantity - alreadyReceived)
    const delta =
      options?.receiveQty !== undefined
        ? Math.floor(Number(options.receiveQty))
        : remaining

    const reqReceiptId = options?.receiptId?.trim()
    if (reqReceiptId) {
      const existingReceipt = (acq.receiptHistory ?? []).find((r) => r.id === reqReceiptId)
      if (existingReceipt) {
        if (existingReceipt.qty === delta) {
          return {
            ok: true,
            addedQty: 0,
            alreadyReceived: true,
            status: acq.status,
          }
        }
        return {
          ok: false,
          error: `Receipt ID ${reqReceiptId} was already used for ${existingReceipt.qty} unit(s) and cannot be reused with quantity ${delta}.`,
        }
      }
    }

    if (acq.status === "Received & Stocked" || remaining === 0) {
      return {
        ok: true,
        addedQty: 0,
        alreadyReceived: true,
        status: "Received & Stocked" as const,
      }
    }

    if (!Number.isFinite(delta) || delta < 1) {
      return { ok: false, error: "Received quantity must be at least 1." }
    }
    if (delta > remaining) {
      return {
        ok: false,
        error: `Cannot receive ${delta} units; only ${remaining} remaining on order ${acq.id}.`,
      }
    }

    const inv = draft.inventory.find((i) => i.assetId === acq.assetId)
    if (!inv) {
      return {
        ok: false,
        error: `Cannot post receipt: inventory asset "${acq.assetName}" (${acq.assetId}) could not be matched.`,
      }
    }

    const now = new Date().toISOString()
    const nextReceived = alreadyReceived + delta
    acq.receivedQty = nextReceived
    acq.postedToInventoryQty = (acq.postedToInventoryQty ?? 0) + delta
    acq.status =
      nextReceived >= acq.quantity ? "Received & Stocked" : "Partially Received"
    if (acq.status === "Received & Stocked") {
      acq.receivedAt = now
    }
    acq.receiptHistory = [
      ...(acq.receiptHistory ?? []),
      {
        id: reqReceiptId || `RCP-${Date.now().toString().slice(-5)}-${(acq.receiptHistory?.length ?? 0) + 1}`,
        qty: delta,
        receivedAt: now,
        receivedByName: options?.actorName || "Warehouse Operations",
        ...(options?.notes?.trim() ? { notes: options.notes.trim() } : {}),
        postedToInventory: true,
        postedAt: now,
      },
    ]

    inv.totalStock += delta
    inv.availableStock += delta

    const linkedIds = Array.from(
      new Set([
        ...(acq.deficitId ? [acq.deficitId] : []),
        ...(acq.deficitIds ?? []),
      ]),
    )
    const linkedDefs = linkedIds
      .map((id) => draft.deficitQueue.find((d) => d.id === id))
      .filter((d): d is DeficitQueueEntry => Boolean(d))

    // Top up any linked event stock line allocations using newly available stock
    const affectedEventIds = new Set(
      [
        acq.eventId,
        ...linkedDefs.map((d) => d.eventId),
      ].filter((id): id is string => Boolean(id && id !== GENERAL_STOCKROOM_EVENT_ID)),
    )

    if (inv) {
      for (const evtId of affectedEventIds) {
        const order = draft.orderRequests.find((o) => o.eventId === evtId)
        if (!order || !canUpdateManifestBeforeDeparture(order)) continue
        const line = order.stockLines.find((s) => s.assetId === acq.assetId)
        if (line && line.deficitQty > 0 && inv.availableStock > 0) {
          const addAlloc = Math.min(line.deficitQty, inv.availableStock)
          line.allocatedQty += addAlloc
          line.deficitQty = Math.max(
            0,
            line.approvedRequestedQty - line.allocatedQty,
          )
          inv.allocatedStock += addAlloc
          inv.availableStock = Math.max(0, inv.availableStock - addAlloc)
          const prevReleased = line.releasedForLoadQty
          line.requiresWarehouseRelease = false
          line.releasedForLoadQty = line.allocatedQty
          order.manifestPrepared = true
          order.manifestPreparedAt = order.manifestPreparedAt || now
          order.manifestPreparedBy =
            order.manifestPreparedBy ||
            options?.actorName ||
            "Warehouse Replenishment"
          if (prevReleased !== line.releasedForLoadQty && order.loadingChecklist) {
            archiveAndInvalidateLoadingChecklist(
              order,
              "Loading checklist invalidated by replenishment stock release.",
            )
          }
        }
      }
    }

    syncLinkedDeficitsAfterStockPosting(draft, linkedDefs, acq.assetId, delta, now)

    return { ok: true, addedQty: delta, status: acq.status }
  }, { policy: operationPolicy("acquisition:receive", "warehouse", "receive acquisition order") })
}

/**
 * Adjusts available stock for an inventory item to correct a count discrepancy,
 * preserving existing event allocations and recording previous/new counts,
 * reason, user, and timestamp.
 */
export async function adjustWarehouseInventoryStock(payload: {
  assetId: string
  newAvailableStock: number
  reason: string
  actor?: OpsActor
  operationId?: string
  expectedTotalStock?: number
  expectedAvailableStock?: number
  expectedStockRevision?: number
}): Promise<
  | { ok: true; item: WarehouseInventoryItem; adjustment: StockAdjustmentRecord }
  | { ok: false; error: string }
> {
  const preAuth = verifyAuthenticatedWarehouseManager(payload.actor)
  if (!preAuth.ok) {
    return { ok: false, error: preAuth.error }
  }

  return withOperationsAndAuthLocks(() => {
    const verification = verifyAuthenticatedWarehouseManager(payload.actor)
    if (!verification.ok) {
      return { ok: false, error: verification.error }
    }

    if (!reconcilePendingStockRollback(payload.assetId)) {
      return { ok: false, error: PENDING_RECOVERY_ERROR }
    }

    const reason = payload.reason.trim()
    if (!reason) {
      return { ok: false, error: "Enter a reason for the stock adjustment." }
    }
    const nextAvailable = Number(payload.newAvailableStock)
    if (!Number.isFinite(nextAvailable) || !Number.isInteger(nextAvailable) || nextAvailable < 0) {
      return { ok: false, error: "Available stock must be a whole number 0 or greater." }
    }

    const currentStore = readOperationsStore()
    const currentItem = currentStore.inventory.find(
      (i) => i.assetId === payload.assetId,
    )

    if (payload.operationId) {
      const existingAdj = currentStore.stockAdjustments?.find(
        (a) => a.id === payload.operationId,
      )
      const existingAudit = getAuthState().audit.find(
        (e) =>
          e.operationId === payload.operationId &&
          e.action === "Inventory stock adjusted",
      )
      if (existingAdj || existingAudit) {
        const opTypeMatches =
          !existingAdj?.operationType ||
          existingAdj.operationType === "adjustWarehouseInventoryStock"
        const baselineTotalMatches =
          payload.expectedTotalStock === undefined ||
          payload.expectedTotalStock === existingAdj?.previousTotalStock
        const baselineAvailMatches =
          payload.expectedAvailableStock === undefined ||
          payload.expectedAvailableStock === existingAdj?.previousAvailableStock
        const baselineRevMatches =
          payload.expectedStockRevision === undefined ||
          existingAdj?.previousStockRevision === undefined ||
          payload.expectedStockRevision === existingAdj.previousStockRevision

        const retryFingerprint = computeAdjustStockFingerprint({
          assetId: payload.assetId,
          actorAccountId: verification.actor.accountId,
          expectedTotalStock: payload.expectedTotalStock ?? existingAdj?.previousTotalStock ?? null,
          expectedAvailableStock: payload.expectedAvailableStock ?? existingAdj?.previousAvailableStock ?? null,
          expectedStockRevision: payload.expectedStockRevision ?? existingAdj?.previousStockRevision ?? null,
          newAvailableStock: nextAvailable,
          reason,
        })
        const fingerprintMatches = existingAdj?.requestFingerprint
          ? existingAdj.requestFingerprint === retryFingerprint
          : existingAdj?.newAvailableStock === nextAvailable &&
            existingAdj?.reason.trim() === reason
        const matchesExisting =
          Boolean(existingAdj) &&
          Boolean(existingAudit) &&
          opTypeMatches &&
          baselineTotalMatches &&
          baselineAvailMatches &&
          baselineRevMatches &&
          existingAdj!.assetId === payload.assetId &&
          sameAccountId(existingAdj!.adjustedByAccountId, verification.actor.accountId) &&
          fingerprintMatches
        if (!matchesExisting) {
          return { ok: false, error: CONFLICT_ADJUSTMENT_ERROR }
        }
        if (currentItem) {
          return { ok: true, item: currentItem, adjustment: existingAdj! }
        }
      }
    }

    const requestFingerprint = payload.operationId && currentItem
      ? computeAdjustStockFingerprint({
          assetId: payload.assetId,
          actorAccountId: verification.actor.accountId,
          expectedTotalStock: payload.expectedTotalStock ?? currentItem.totalStock,
          expectedAvailableStock: payload.expectedAvailableStock ?? currentItem.availableStock,
          expectedStockRevision: payload.expectedStockRevision ?? currentItem.stockRevision ?? 0,
          newAvailableStock: nextAvailable,
          reason,
        })
      : undefined

    let rollbackMarker: StockTransactionJournal | null = null

    try {
      const result = mutateOperationsStore((draft) => {
        const inv = draft.inventory.find((i) => i.assetId === payload.assetId)
        if (!inv) {
          return { ok: false as const, error: "Inventory asset not found." }
        }
        if (
          (payload.expectedTotalStock !== undefined &&
            inv.totalStock !== payload.expectedTotalStock) ||
          (payload.expectedAvailableStock !== undefined &&
            inv.availableStock !== payload.expectedAvailableStock) ||
          (payload.expectedStockRevision !== undefined &&
            inv.stockRevision !== undefined &&
            inv.stockRevision !== payload.expectedStockRevision)
        ) {
          return { ok: false as const, error: OUTDATED_INVENTORY_ERROR }
        }
        const previousTotalStock = inv.totalStock
        const previousAvailableStock = inv.availableStock
      const committedStock =
        inv.allocatedStock +
        inv.dispatchedStock +
        inv.damagedCount +
        inv.missingCount
      const newTotalStock = committedStock + nextAvailable
      const totalDelta = newTotalStock - previousTotalStock
      const availableDelta = nextAvailable - previousAvailableStock

      if (totalDelta === 0 && availableDelta === 0) {
        return { ok: false as const, error: "Stock quantities are unchanged." }
      }

      const adjustmentType: StockAdjustmentType =
        totalDelta !== 0 && availableDelta !== 0
          ? "Total & available stock"
          : totalDelta !== 0
            ? "Total stock"
            : "Available stock"
      const adjustmentId =
        payload.operationId ||
        `ADJ-${Date.now().toString(36).toUpperCase()}-${(draft.stockAdjustments?.length ?? 0) + 1}`
      const changedFields: Array<"totalStock" | "availableStock"> = [
        ...(totalDelta !== 0 ? (["totalStock"] as const) : []),
        ...(availableDelta !== 0 ? (["availableStock"] as const) : []),
      ]
      const nowIso = new Date().toISOString()
      const prevRev = inv.stockRevision ?? 0
      const journal: StockTransactionJournal = {
        version: 2,
        operationId: adjustmentId,
        operationType: "adjustWarehouseInventoryStock",
        requestFingerprint,
        assetId: inv.assetId,
        actorAccountId: verification.actor.accountId,
        actorName: verification.actor.name,
        actorEmail: verification.actor.email,
        actorRole: verification.actor.role,
        previousTotalStock,
        previousAvailableStock,
        intendedTotalStock: newTotalStock,
        intendedAvailableStock: nextAvailable,
        previousStockRevision: prevRev,
        expectedStockRevisionAfterWrite: prevRev + 1,
        changedFields,
        reason,
        timestamp: nowIso,
        status: "pending_write",
      }
      if (!savePendingRollback(journal, { requirePersistence: true })) {
        return { ok: false as const, error: STOCK_SAVE_ERROR }
      }
      rollbackMarker = journal

      inv.availableStock = nextAvailable
      inv.totalStock = newTotalStock

      const adjustment: StockAdjustmentRecord = {
        id: adjustmentId,
        operationType: "adjustWarehouseInventoryStock",
        requestFingerprint,
        previousStockRevision: prevRev,
        assetId: inv.assetId,
        assetCode: inv.assetCode,
        assetName: inv.name,
        previousTotalStock,
        newTotalStock,
        previousAvailableStock,
        newAvailableStock: nextAvailable,
        delta: availableDelta,
        totalDelta,
        availableDelta,
        adjustmentType,
        reason,
        adjustedByAccountId: verification.actor.accountId,
        adjustedByName: verification.actor.name,
        adjustedByEmail: verification.actor.email,
        adjustedAt: nowIso,
      }
      draft.stockAdjustments = [adjustment, ...(draft.stockAdjustments ?? [])]
      return { ok: true as const, item: inv, adjustment }
    }, { rollbackOnStorageFailure: true, policy: operationPolicy("inventory:stock:adjust", "warehouse", "adjust inventory stock", payload.actor) })

    if (!result.ok && rollbackMarker) {
      clearPendingRollback((rollbackMarker as StockTransactionJournal).operationId)
    }

    if (result.ok) {
      const activeJournal = rollbackMarker as StockTransactionJournal | null
      if (activeJournal) {
        savePendingRollback({ ...activeJournal, status: "ops_written" })
      }
      try {
        recordStockAdjustmentAudit(result.adjustment, verification.actor, true)
        const persistedOps = readOperationsStore()
        const adjVerified = (persistedOps.stockAdjustments ?? []).some(
          (a) => a.id === result.adjustment.id && a.assetId === payload.assetId,
        )
        const auditVerified = getAuthState().audit.some(
          (e) =>
            e.operationId === result.adjustment.id &&
            e.action === "Inventory stock adjusted",
        )
        if (!adjVerified || !auditVerified) {
          throw new Error("Transaction verification failed.")
        }
        clearPendingRollback(activeJournal?.operationId)
      } catch {
        if (activeJournal) rollbackStockAdjustment(activeJournal)
        return { ok: false, error: STOCK_SAVE_ERROR }
      }
    }
    return result
  } catch {
    if (rollbackMarker) {
      clearPendingRollback((rollbackMarker as StockTransactionJournal).operationId)
    }
    return { ok: false, error: STOCK_SAVE_ERROR }
  }
  })
}
