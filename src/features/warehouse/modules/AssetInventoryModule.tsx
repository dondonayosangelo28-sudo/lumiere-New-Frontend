import { Suspense, lazy, useEffect, useRef, useState, type FormEvent } from "react"
import {
  ChevronDown,
  ClipboardList,
  ImagePlus,
  LayoutGrid,
  List,
  Loader2,
  Maximize2,
  PackageOpen,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import { fieldCls } from "../../../components/admin/AdminKit"
import { currentAccount } from "../../../auth/session"
import { accountName } from "../../../auth/store"
import Modal from "../../../components/overlay/Modal"
import OverlayLayer from "../../../components/overlay/OverlayLayer"
import DatePicker from "../../../components/ui/DatePicker"
import Dropdown from "../../../components/ui/Dropdown"
import RowMenu from "../../../components/ui/RowMenu"
import SearchableDropdown from "../../../components/ui/SearchableDropdown"
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  cx,
} from "../../../components/ui/ui"
import {
  isCutoutImage,
  trimTransparentMarginsForThumbnail,
  validateAssetPhotoFile,
} from "../background-removal/studio-image"
import type { StudioSnapshot } from "../background-removal/studio-session"
import type { ThumbnailFraming } from "../background-removal/thumbnail-framing"
import {
  FieldError,
  Visual,
  textareaCls,
} from "../../event-manager/shared"
import {
  GENERAL_STOCKROOM_EVENT_ID,
  addWarehouseInventoryCategory,
  createReplenishmentRequest,
  createWarehouseInventoryItem,
  deleteWarehouseInventoryCategory,
  deleteWarehouseInventoryItem,
  evaluateWarehouseInventoryDeletion,
  getVendorSelectOptions,
  updateWarehouseInventoryItem,
  useOperationsStore,
  validateWarehouseInventoryItemInput,
  type OperationsNavigationContext,
  type OpsActor,
  type WarehouseInventoryItem,
  type WarehouseInventoryValidationErrors,
} from "../../../operations/store"
import { getManilaNowParts } from "../../../operations/scheduling"
import { useNotify } from "../warehouse-shared"
import AssetDetailsModal from "./AssetDetailsModal"

const INVENTORY_CATEGORY_OPTIONS = [
  "Florals",
  "Foliage",
  "Vessels",
  "Candles",
  "Furniture",
  "Lighting",
  "Structure",
  "Decor",
  "Tabletop",
  "Linens",
]

type NewItemDraft = {
  image: string
  thumbnailFraming?: ThumbnailFraming
  name: string
  category: string
  description: string
  height: string
  width: string
  material: string
  color: string
  stock: string
  availableStock: string
  adjustmentReason: string
  primaryVendorId: string
  estimatedHoursPerUnitOrSet: string
  estimateBasis: "per-unit" | "complete-set"
  defaultSharedShiftMinCrew: string
}

const emptyDraft = (): NewItemDraft => ({
  image: "",
  name: "",
  category: "",
  description: "",
  height: "",
  width: "",
  material: "",
  color: "",
  stock: "",
  availableStock: "",
  adjustmentReason: "",
  primaryVendorId: "",
  estimatedHoursPerUnitOrSet: "",
  estimateBasis: "per-unit",
  defaultSharedShiftMinCrew: "",
})

let studioModulePromise:
  | Promise<typeof import("../background-removal/BackgroundRemovalStudioModal")>
  | undefined

function loadStudioModule() {
  studioModulePromise ??= import(
    "../background-removal/BackgroundRemovalStudioModal"
  ).catch((error) => {
    studioModulePromise = undefined
    throw error
  })
  return studioModulePromise
}

function prefetchStudio() {
  // Fetch the lazy UI while the user opens the file picker. Do not start
  // segmentation or download model weights until an image is selected.
  void loadStudioModule().catch(() => { })
}

const BackgroundRemovalStudioModal = lazy(loadStudioModule)

function StudioLoadingDialog({ onCancel }: { onCancel: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null)
  return (
    <OverlayLayer
      panelRef={panelRef}
      onClose={onCancel}
      className="fixed inset-0 grid place-items-center bg-black/60 backdrop-blur-sm p-4"
    >
      <div className="absolute inset-0" onClick={onCancel} aria-hidden />
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Opening Background Removal Studio"
        onClick={(e) => e.stopPropagation()}
        className="relative flex w-full max-w-sm items-center justify-between gap-3 rounded-2xl border border-line bg-panel px-4 py-3.5 text-xs font-medium text-ink shadow-2xl outline-none"
      >
        <div className="flex items-center gap-2.5">
          <Loader2 className="size-4 shrink-0 animate-spin" />
          <span>Opening Background Removal Studio…</span>
        </div>
        <Button
          type="button"
          variant="ghost"
          onClick={onCancel}
          className="h-7 px-2.5 text-xs"
        >
          Cancel
        </Button>
      </div>
    </OverlayLayer>
  )
}

function AssetListThumbnail({ src, label }: { src?: string; label: string }) {
  const [trimmedSrc, setTrimmedSrc] = useState<string | undefined>(src)

  useEffect(() => {
    let active = true
    setTrimmedSrc(src)
    if (!src) return
    void trimTransparentMarginsForThumbnail(src).then((resolved) => {
      if (active) setTrimmedSrc(resolved)
    })
    return () => {
      active = false
    }
  }, [src])

  return (
    <Visual
      src={trimmedSrc}
      label={label}
      fit="contain"
      className={cx(
        "size-12 shrink-0 rounded-md",
        isCutoutImage(src) && "em-product em-product--cutout wh-asset-list-thumb",
      )}
    />
  )
}

export default function AssetInventoryModule({
  actor,
  onNavigate,
}: {
  actor: OpsActor
  onNavigate: (
    route: string,
    ctx?: string | Partial<OperationsNavigationContext>,
  ) => void
}) {
  const state = useOperationsStore()
  const notify = useNotify()
  const [query, setQuery] = useState("")
  const [catFilter, setCatFilter] = useState("All")
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid")

  const [addModalOpen, setAddModalOpen] = useState(false)
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null)
  const [editingBaseline, setEditingBaseline] = useState<{
    totalStock: number
    availableStock: number
    stockRevision?: number
    recordRevision: number
  } | null>(null)
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null)
  const [draft, setDraft] = useState<NewItemDraft>(emptyDraft)
  const [errors, setErrors] = useState<WarehouseInventoryValidationErrors>({})
  const [submitError, setSubmitError] = useState("")
  const [studioSession, setStudioSession] = useState<
    | { kind: "file"; file: File }
    | {
      kind: "reopen"
      imageSrc: string
      framing?: ThumbnailFraming
      snapshot?: StudioSnapshot | null
    }
    | null
  >(null)
  const [savedStudioSnapshot, setSavedStudioSnapshot] =
    useState<StudioSnapshot | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const pendingOpIdRef = useRef<string | null>(null)
  const pendingOpFingerprintRef = useRef<string | null>(null)
  const categoryOperationIdRef = useRef<string | null>(null)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deleteError, setDeleteError] = useState("")
  const [deleting, setDeleting] = useState(false)
  const [addingCategory, setAddingCategory] = useState(false)
  const [newCategoryName, setNewCategoryName] = useState("")
  const [newCategoryError, setNewCategoryError] = useState("")
  const [manageCategoriesOpen, setManageCategoriesOpen] = useState(false)
  const [manageCategorySearch, setManageCategorySearch] = useState("")
  const [pendingDeleteCategory, setPendingDeleteCategory] = useState<string | null>(null)
  const [replacementCategory, setReplacementCategory] = useState("")
  const [manageCategoryError, setManageCategoryError] = useState("")
  const fileInputRef = useRef<HTMLInputElement>(null)

  const supplierOptions = getVendorSelectOptions(
    state.vendors ?? [],
    editingAssetId ? draft.primaryVendorId : undefined,
  )
  const requestSupplierOptions = getVendorSelectOptions(
    state.vendors ?? [],
    undefined,
    { vendorType: "Event Asset" },
  )
  const deletedCategorySet = new Set(
    (state.deletedInventoryCategories ?? []).map((c) => c.trim().toLowerCase()),
  )
  const categories = [
    "All",
    ...Array.from(
      new Set([
        ...state.inventory.map((i) => i.category),
        ...(state.customInventoryCategories ?? []),
      ]),
    ),
  ]
  const modalCategories = Array.from(
    new Set([
      ...INVENTORY_CATEGORY_OPTIONS.filter(
        (cat) => !deletedCategorySet.has(cat.toLowerCase()),
      ),
      ...(state.customInventoryCategories ?? []),
      ...state.inventory.map((i) => i.category),
    ]),
  )
  const categoryAssetCounts = new Map<string, number>()
  for (const item of state.inventory) {
    const key = item.category.trim().toLowerCase()
    categoryAssetCounts.set(key, (categoryAssetCounts.get(key) ?? 0) + 1)
  }
  const getCategoryAssetCount = (cat: string) =>
    categoryAssetCounts.get(cat.trim().toLowerCase()) ?? 0

  const filtered = state.inventory.filter((item) => {
    if (catFilter !== "All" && item.category !== catFilter) return false
    if (
      query.trim() &&
      !`${item.name} ${item.assetCode} ${item.category} ${item.material ?? ""} ${item.color ?? ""}`
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    )
      return false
    return true
  })

  const [requestAssetId, setRequestAssetId] = useState<string | null>(null)
  const [requestQtyInput, setRequestQtyInput] = useState("1")
  const [requestVendorId, setRequestVendorId] = useState("")
  const [requestNeededBy, setRequestNeededBy] = useState("")
  const [requestError, setRequestError] = useState("")
  const requestOperationIdRef = useRef<string | null>(null)

  const todayManila = getManilaNowParts().dateKey

  const openRequestReplenishment = (item: WarehouseInventoryItem) => {
    requestOperationIdRef.current = `rep-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    setRequestAssetId(item.assetId)
    setRequestQtyInput("1")
    setRequestVendorId("")
    setRequestNeededBy("")
    setRequestError("")
  }

  const requestAsset = requestAssetId
    ? state.inventory.find((i) => i.assetId === requestAssetId) ?? null
    : null
  const existingGeneralRequest = requestAsset
    ? state.deficitQueue.find(
      (d) =>
        d.assetId === requestAsset.assetId &&
        (d.isGeneralStockroom || d.eventId === GENERAL_STOCKROOM_EVENT_ID) &&
        d.status !== "Fulfilled",
    ) ?? null
    : null

  const handleSubmitReplenishment = async (e: FormEvent) => {
    e.preventDefault()
    if (!requestAsset) return
    setRequestError("")
    const qty = Number(requestQtyInput.trim())
    if (!requestQtyInput.trim() || !Number.isInteger(qty) || qty < 1) {
      setRequestError("Enter a positive whole-number quantity.")
      return
    }
    const res = await createReplenishmentRequest(actor, {
      operationId: requestOperationIdRef.current ?? undefined,
      assetId: requestAsset.assetId,
      quantity: qty,
      preferredVendorId: requestVendorId.trim() || undefined,
      neededByDate: requestNeededBy.trim() || undefined,
    })
    if (!res.ok || (res as { savedToStorage?: boolean }).savedToStorage === false) {
      setRequestError(
        !res.ok
          ? res.error
          : (res as { persistenceWarning?: string }).persistenceWarning ||
              "Unable to save your changes. Please try again.",
      )
      return
    }
    requestOperationIdRef.current = null
    setRequestAssetId(null)
    notify("Request added to the General queue")
  }

  const handleViewRequestInGeneral = (deficitId: string) => {
    setRequestAssetId(null)
    onNavigate("module-replenishment-deficits", {
      subView: "general",
      eventId: GENERAL_STOCKROOM_EVENT_ID,
      requestId: deficitId,
    })
  }

  const selectedAsset = selectedAssetId
    ? state.inventory.find((i) => i.assetId === selectedAssetId) ?? null
    : null
  const editingAsset = editingAssetId
    ? state.inventory.find((i) => i.assetId === editingAssetId) ?? null
    : null
  const deleteEvaluation =
    deleteConfirmOpen && editingAsset
      ? evaluateWarehouseInventoryDeletion(state, editingAsset.assetId)
      : null

  const openDeleteConfirm = () => {
    if (!editingAsset) return
    setDeleteError("")
    setDeleteConfirmOpen(true)
  }

  const handleConfirmDelete = async () => {
    if (!editingAsset || deleting) return
    setDeleteError("")
    setDeleting(true)
    const res = await deleteWarehouseInventoryItem(editingAsset.assetId, editingBaseline?.recordRevision)
    setDeleting(false)
    if (!res.ok || (res as { savedToStorage?: boolean }).savedToStorage === false) {
      setDeleteError(
        !res.ok
          ? res.error
          : (res as { persistenceWarning?: string }).persistenceWarning ||
              "Unable to save your changes. Please try again.",
      )
      return
    }
    setDeleteConfirmOpen(false)
    setAddModalOpen(false)
    setEditingAssetId(null)
    if (selectedAssetId === res.item.assetId) {
      setSelectedAssetId(null)
    }
    notify(`Deleted "${res.item.name}" from inventory.`)
  }

  const openAddModal = () => {
    setEditingAssetId(null)
    setDraft(emptyDraft())
    setSavedStudioSnapshot(null)
    setErrors({})
    setSubmitError("")
    pendingOpIdRef.current = null
    pendingOpFingerprintRef.current = null
    setAddingCategory(false)
    setNewCategoryName("")
    setNewCategoryError("")
    setAddModalOpen(true)
  }

  const openEditModal = (item: WarehouseInventoryItem) => {
    setEditingAssetId(item.assetId)
    setEditingBaseline({
      totalStock: item.totalStock,
      availableStock: item.availableStock,
      stockRevision: item.stockRevision,
      recordRevision: item.recordRevision ?? 0,
    })
    setDraft({
      name: item.name,
      category: item.category,
      description: item.description ?? "",
      height: item.height !== undefined ? String(item.height) : "",
      width: item.width !== undefined ? String(item.width) : "",
      material: item.material ?? "",
      color: item.color ?? "",
      stock: String(item.totalStock),
      availableStock: String(item.availableStock),
      adjustmentReason: "",
      primaryVendorId: item.primaryVendorId ?? "",
      image: item.image,
      thumbnailFraming: item.thumbnailFraming,
      estimatedHoursPerUnitOrSet:
        item.estimatedHoursPerUnitOrSet !== undefined
          ? String(item.estimatedHoursPerUnitOrSet)
          : "",
      estimateBasis: item.estimateBasis ?? "per-unit",
      defaultSharedShiftMinCrew:
        item.defaultSharedShiftMinCrew !== undefined
          ? String(item.defaultSharedShiftMinCrew)
          : "",
    })
    setSavedStudioSnapshot(null)
    setErrors({})
    setSubmitError("")
    pendingOpIdRef.current = null
    pendingOpFingerprintRef.current = null
    setAddingCategory(false)
    setNewCategoryName("")
    setNewCategoryError("")
    categoryOperationIdRef.current = null
    setAddModalOpen(true)
  }

  const closeAddModal = () => {
    if (submittingRef.current || studioSession) return
    setAddModalOpen(false)
    setEditingAssetId(null)
    setEditingBaseline(null)
    pendingOpIdRef.current = null
    pendingOpFingerprintRef.current = null
    categoryOperationIdRef.current = null
    setAddingCategory(false)
    setNewCategoryName("")
    setNewCategoryError("")
  }

  const openManageCategoriesModal = () => {
    setManageCategoriesOpen(true)
    setManageCategorySearch("")
    setPendingDeleteCategory(null)
    setReplacementCategory("")
    setManageCategoryError("")
  }

  const closeManageCategoriesModal = () => {
    setManageCategoriesOpen(false)
    setManageCategorySearch("")
    setPendingDeleteCategory(null)
    setReplacementCategory("")
    setManageCategoryError("")
  }

  const handleConfirmDeleteCategory = async () => {
    if (!pendingDeleteCategory) return
    const inUseCount = getCategoryAssetCount(pendingDeleteCategory)
    const res = await deleteWarehouseInventoryCategory(
      pendingDeleteCategory,
      inUseCount > 0 ? replacementCategory : undefined,
    )
    if (!res.ok || (res as { savedToStorage?: boolean }).savedToStorage === false) {
      setManageCategoryError(
        !res.ok
          ? res.error
          : (res as { persistenceWarning?: string }).persistenceWarning ||
              "Unable to save your changes. Please try again.",
      )
      return
    }
    const deletedLower = res.deletedCategory.toLowerCase()
    if (draft.category.trim().toLowerCase() === deletedLower) {
      updateField("category", "")
    }
    if (catFilter.trim().toLowerCase() === deletedLower) {
      setCatFilter("All")
    }
    closeManageCategoriesModal()
    notify(
      res.reassignedCount > 0
        ? `Deleted "${res.deletedCategory}" and moved ${res.reassignedCount} ${res.reassignedCount === 1 ? "asset" : "assets"} to "${res.replacementCategory}".`
        : `Deleted category "${res.deletedCategory}".`,
    )
  }

  const handleSaveCategory = async () => {
    if (!categoryOperationIdRef.current) {
      categoryOperationIdRef.current = `cat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    }
    const res = await addWarehouseInventoryCategory(
      newCategoryName,
      INVENTORY_CATEGORY_OPTIONS,
      { operationId: categoryOperationIdRef.current },
    )
    if (!res.ok || (res as { savedToStorage?: boolean }).savedToStorage === false) {
      setNewCategoryError(
        !res.ok
          ? res.error
          : (res as { persistenceWarning?: string }).persistenceWarning ||
              "Unable to save your changes. Please try again.",
      )
      return
    }
    categoryOperationIdRef.current = null
    updateField("category", res.category)
    setAddingCategory(false)
    setNewCategoryName("")
    setNewCategoryError("")
    notify(`Added category "${res.category}".`)
  }

  const updateField = <K extends keyof NewItemDraft>(
    key: K,
    value: NewItemDraft[K],
  ) => {
    setDraft((prev) => ({ ...prev, [key]: value }))
    setSubmitError("")
    if (key in errors || key === "stock" || key === "availableStock") {
      setErrors((prev) => {
        const next = { ...prev }
        delete next[key as keyof WarehouseInventoryValidationErrors]
        if (key === "stock") {
          delete next.availableStock
          delete next.adjustmentReason
        }
        if (key === "availableStock") {
          delete next.stock
          delete next.adjustmentReason
        }
        return next
      })
    }
  }

  const handlePhotoUpload = (file?: File) => {
    if (!file) return
    setSubmitError("")
    setErrors((prev) => ({ ...prev, image: undefined }))
    try {
      validateAssetPhotoFile(file)
      setStudioSession({ kind: "file", file })
    } catch (err) {
      setErrors((prev) => ({
        ...prev,
        image:
          err instanceof Error ? err.message : "This image could not be read.",
      }))
    }
  }

  const handleCreateItem = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submittingRef.current || studioSession) return
    setSubmitError("")

    const stockChanged = Boolean(
      editingAssetId &&
      editingBaseline &&
      (draft.stock.trim() !== String(editingBaseline.totalStock) ||
        draft.availableStock.trim() !== String(editingBaseline.availableStock)),
    )

    const payload = {
      name: draft.name,
      category: draft.category,
      description: draft.description,
      height: draft.height,
      width: draft.width,
      material: draft.material,
      color: draft.color,
      stock: draft.stock,
      ...(editingAssetId ? { availableStock: draft.availableStock } : {}),
      ...(stockChanged ? { adjustmentReason: draft.adjustmentReason } : {}),
      primaryVendorId: draft.primaryVendorId,
      image: draft.image,
      thumbnailFraming: draft.thumbnailFraming,
      estimatedHoursPerUnitOrSet: draft.estimatedHoursPerUnitOrSet,
      estimateBasis: draft.estimateBasis,
      defaultSharedShiftMinCrew: draft.defaultSharedShiftMinCrew,
    }

    const check = validateWarehouseInventoryItemInput(payload, {
      currentVendorId: editingAsset?.primaryVendorId,
      requireImage: !editingAssetId,
    })

    if (!check.parsed || (stockChanged && !draft.adjustmentReason.trim())) {
      setErrors({
        ...check.errors,
        ...(stockChanged && !draft.adjustmentReason.trim()
          ? { adjustmentReason: "Enter a reason for the stock adjustment." }
          : {}),
      })
      return
    }

    const activeAccount = currentAccount()
    const actor = activeAccount
      ? {
        accountId: activeAccount.id,
        name: accountName(activeAccount),
        email: activeAccount.email,
        role: activeAccount.role,
      }
      : undefined

    let operationId: string | undefined
    if (stockChanged && editingAssetId) {
      const fingerprint = JSON.stringify([
        editingAssetId,
        editingBaseline?.totalStock ?? null,
        editingBaseline?.availableStock ?? null,
        editingBaseline?.stockRevision ?? null,
        draft.name.trim(),
        draft.category,
        draft.description.trim(),
        draft.height.trim(),
        draft.width.trim(),
        draft.material.trim(),
        draft.color.trim(),
        draft.stock.trim(),
        draft.availableStock.trim(),
        draft.primaryVendorId,
        draft.image,
        draft.thumbnailFraming,
        draft.estimatedHoursPerUnitOrSet,
        draft.estimateBasis,
        draft.defaultSharedShiftMinCrew,
        draft.adjustmentReason.trim(),
      ])
      if (pendingOpFingerprintRef.current !== fingerprint || !pendingOpIdRef.current) {
        pendingOpFingerprintRef.current = fingerprint
        pendingOpIdRef.current = `ADJ-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
      }
      operationId = pendingOpIdRef.current
    }

    submittingRef.current = true
    setSubmitting(true)
    try {
      const res = editingAssetId
        ? await updateWarehouseInventoryItem(editingAssetId, payload, {
          actor,
          expectedTotalStock: editingBaseline?.totalStock,
          expectedAvailableStock: editingBaseline?.availableStock,
          expectedStockRevision: editingBaseline?.stockRevision,
          expectedRecordRevision: editingBaseline?.recordRevision,
          operationId,
        })
        : await createWarehouseInventoryItem(payload)

      if (!res.ok || (res as { savedToStorage?: boolean }).savedToStorage === false) {
        if (!res.ok) {
          setErrors(res.errors)
          if (Object.keys(res.errors).length === 0 && res.error) {
            setSubmitError(res.error)
          }
        } else {
          setSubmitError(
            (res as { persistenceWarning?: string }).persistenceWarning ||
              "Unable to save your changes. Please try again.",
          )
        }
        return
      }

      setDraft(emptyDraft())
      setSavedStudioSnapshot(null)
      setEditingAssetId(null)
      setEditingBaseline(null)
      pendingOpIdRef.current = null
      pendingOpFingerprintRef.current = null
      setErrors({})
      setSubmitError("")
      setAddModalOpen(false)
      notify(
        editingAssetId
          ? `Updated ${res.item.name} (${res.item.assetCode}).`
          : `Added ${res.item.name} (${res.item.assetCode}) to inventory.`,
      )
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={["Dashboard", "Warehouse Operations Manager", "Asset Inventory"]}
        title="Asset Inventory"
        subtitle="Review available, allocated, and dispatched stock."
        actions={
          <Button type="button" icon={Plus} onClick={openAddModal}>
            Add item
          </Button>
        }
      />

      <div className="em-toolbar">
        <div role="group" aria-label="Category" className="em-chips">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              aria-pressed={catFilter === cat}
              className="em-chip"
              onClick={() => setCatFilter(cat)}
            >
              {cat === "All" ? "All categories" : cat}
            </button>
          ))}
        </div>
        <div className="flex w-full flex-wrap items-center justify-end gap-3 md:w-auto">
          <label className="em-search">
            <Search size={15} strokeWidth={1.5} aria-hidden />
            <span className="sr-only">Search assets</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search assets"
            />
          </label>
          <div
            role="group"
            aria-label="Inventory view"
            className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-line bg-card p-1"
          >
            <button
              type="button"
              aria-pressed={viewMode === "grid"}
              onClick={() => setViewMode("grid")}
              className={cx(
                "inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-colors",
                viewMode === "grid"
                  ? "bg-invert text-invert-fg"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <LayoutGrid size={14} aria-hidden />
              Grid
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "list"}
              onClick={() => setViewMode("list")}
              className={cx(
                "inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-colors",
                viewMode === "list"
                  ? "bg-invert text-invert-fg"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <List size={14} aria-hidden />
              List
            </button>
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="mt-5 rounded-xl border border-dashed border-line py-12 text-center text-sm text-muted-foreground">
          No matching inventory items.
        </div>
      ) : viewMode === "grid" ? (
        <ul
          className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
          aria-label="Warehouse asset inventory"
        >
          {filtered.map((item) => {
            const isLow = item.availableStock <= item.reorderThreshold
            const isCutout = isCutoutImage(item.image)
            const freeRatio =
              item.totalStock > 0
                ? Math.min(
                  100,
                  Math.max(0, (item.availableStock / item.totalStock) * 100),
                )
                : 0
            return (
              <li key={item.assetId} className="em-asset-card">
                <button
                  type="button"
                  onClick={() => setSelectedAssetId(item.assetId)}
                  className="flex h-full w-full cursor-pointer flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/50"
                >
                  <div className="relative w-full">
                    {item.image ? (
                      <Visual
                        src={item.image}
                        label={item.name}
                        icon={PackageOpen}
                        framing={item.thumbnailFraming}
                        className={cx(
                          "em-asset-card-media em-product",
                          isCutout && "em-product--cutout",
                        )}
                      />
                    ) : (
                      <div className="em-asset-card-media flex flex-col items-center justify-center gap-1.5 bg-elev text-muted-foreground">
                        <ImagePlus size={22} strokeWidth={1.6} aria-hidden="true" />
                        <span className="text-xs font-medium">No image</span>
                      </div>
                    )}
                    {isLow && (
                      <div className="absolute right-3 top-3">
                        <Badge tone="warning">Low Stock</Badge>
                      </div>
                    )}
                  </div>
                  <div className="em-pitch-card-body flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="em-eyebrow">{item.category}</p>
                      <span className="text-[11px] font-semibold tabular-nums text-muted-foreground">
                        {item.assetCode}
                      </span>
                    </div>
                    <p className="em-card-title mt-1.5">{item.name}</p>
                    <dl className="em-asset-stats">
                      <div>
                        <dt>Available / Total</dt>
                        <dd>
                          {item.availableStock} / {item.totalStock} {item.unit}
                        </dd>
                      </div>
                      <div>
                        <dt>Allocated · Dispatched</dt>
                        <dd>
                          {item.allocatedStock} · {item.dispatchedStock}
                        </dd>
                      </div>
                    </dl>
                    <div
                      className="em-meter"
                      role="img"
                      aria-label={`${item.availableStock} of ${item.totalStock} available`}
                    >
                      <span style={{ width: `${freeRatio}%` }} />
                    </div>
                  </div>
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <Card className="mt-5 p-5">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="py-3 pr-4">Asset</th>
                  <th className="py-3 pr-4">Total Stock</th>
                  <th className="py-3 pr-4">Available</th>
                  <th className="py-3 pr-4">Allocated</th>
                  <th className="py-3 pr-4">Dispatched</th>
                  <th className="py-3 pr-4">Damaged / Missing</th>
                  <th className="py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filtered.map((item) => {
                  const isLow = item.availableStock <= item.reorderThreshold
                  return (
                    <tr
                      key={item.assetId}
                      onClick={() => setSelectedAssetId(item.assetId)}
                      className="cursor-pointer hover:bg-fg/[0.03]"
                    >
                      <td className="py-3 pr-4">
                        <div className="flex items-center gap-3">
                          <AssetListThumbnail src={item.image} label={item.name} />
                          <div>
                            <div className="font-semibold text-foreground">
                              {item.name}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {item.assetCode} · {item.category}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 pr-4 font-semibold tabular-nums">
                        {item.totalStock}
                      </td>
                      <td className="py-3 pr-4 tabular-nums">
                        <span className="mr-2 font-semibold">
                          {item.availableStock}
                        </span>
                        {isLow && <Badge tone="warning">Low Stock</Badge>}
                      </td>
                      <td className="py-3 pr-4 tabular-nums">
                        {item.allocatedStock}
                      </td>
                      <td className="py-3 pr-4 tabular-nums">
                        {item.dispatchedStock}
                      </td>
                      <td className="py-3 pr-4 tabular-nums text-xs">
                        {item.damagedCount > 0 || item.missingCount > 0 ? (
                          <Badge tone="danger">
                            {item.damagedCount} dmg · {item.missingCount} mis
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </td>
                      <td
                        className="py-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex justify-end">
                          <RowMenu
                            label={`Actions for ${item.name}`}
                            items={[
                              {
                                label: "Request stock",
                                icon: ClipboardList,
                                onClick: () => openRequestReplenishment(item),
                              },
                              {
                                label: "Edit asset",
                                icon: Pencil,
                                onClick: () => openEditModal(item),
                              },
                            ]}
                          />
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal
        open={Boolean(requestAsset)}
        onClose={() => setRequestAssetId(null)}
        title="Request stock"
        compact
      >
        {requestAsset && (
          <div className="space-y-3.5">
            <div className="rounded-lg border border-line bg-elev/40 px-3 py-2.5 text-xs">
              <div className="font-semibold text-foreground">
                {requestAsset.name}
              </div>
              <div className="mt-0.5 text-muted-foreground">
                SKU {requestAsset.assetCode} · Available: {requestAsset.availableStock}
              </div>
            </div>

            {existingGeneralRequest ? (
              <div className="space-y-3">
                <div className="rounded-lg border border-line bg-elev/30 p-3 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      Open General request already exists
                    </span>
                    <Badge tone="info">{existingGeneralRequest.status}</Badge>
                  </div>
                  <div className="text-muted-foreground">
                    Requested: {existingGeneralRequest.initialShortageQty ?? existingGeneralRequest.shortageQty} units · Urgency: {existingGeneralRequest.urgency}
                    {existingGeneralRequest.neededByDate ? ` · Needed by ${existingGeneralRequest.neededByDate}` : ""}
                  </div>
                  {existingGeneralRequest.notes && (
                    <div className="text-muted-foreground">{existingGeneralRequest.notes}</div>
                  )}
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setRequestAssetId(null)}
                  >
                    Close
                  </Button>
                  <Button
                    type="button"
                    onClick={() => handleViewRequestInGeneral(existingGeneralRequest.id)}
                  >
                    View request
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmitReplenishment} className="space-y-3.5">
                <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                  <Field label="Quantity">
                    <Input
                      type="number"
                      min={1}
                      step={1}
                      value={requestQtyInput}
                      onChange={(e) => {
                        setRequestQtyInput(e.target.value)
                        setRequestError("")
                      }}
                    />
                  </Field>

                  <div className="min-w-0">
                    <span className="mb-2 block text-[14px] font-semibold text-foreground">
                      Supplier
                    </span>
                    <div className="relative">
                      <SearchableDropdown
                        aria-label="Supplier"
                        value={requestVendorId}
                        onChange={(value) => {
                          setRequestVendorId(value)
                          setRequestError("")
                        }}
                        options={requestSupplierOptions}
                        placeholder="Select supplier"
                        searchPlaceholder="Search supplier name or type..."
                        emptyMessage="No matching suppliers."
                        className={cx(fieldCls, "appearance-none pr-9 text-left")}
                      />
                      {requestVendorId ? (
                        <button
                          type="button"
                          onClick={() => {
                            setRequestVendorId("")
                            setRequestError("")
                          }}
                          aria-label="Clear supplier"
                          className="absolute right-2.5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:bg-elev hover:text-foreground"
                        >
                          <X size={14} aria-hidden />
                        </button>
                      ) : (
                        <ChevronDown
                          size={16}
                          aria-hidden
                          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                        />
                      )}
                    </div>
                  </div>
                </div>

                <Field label="Needed-by date">
                  <DatePicker
                    aria-label="Needed-by date"
                    value={requestNeededBy}
                    min={todayManila}
                    today={todayManila}
                    onChange={(nextDate) => {
                      setRequestNeededBy(nextDate)
                      setRequestError("")
                    }}
                  />
                </Field>

                {requestError && (
                  <p className="text-xs font-medium text-danger">{requestError}</p>
                )}

                <div className="flex justify-end gap-2 pt-0.5">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setRequestAssetId(null)}
                  >
                    Cancel
                  </Button>
                  <Button type="submit">Submit request</Button>
                </div>
              </form>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={addModalOpen}
        onClose={closeAddModal}
        title={editingAssetId ? "Edit Asset" : "Add New Item"}
        panelClassName="w-full max-w-[460px] !p-0 flex flex-col !overflow-hidden [&>div:first-child]:px-5 [&>div:first-child]:pt-3.5 [&>div:first-child]:pb-3 [&>div:first-child]:!mb-0 [&>div:first-child]:border-b [&>div:first-child]:border-line [&>div:first-child]:shrink-0"
      >
        <form
          onSubmit={handleCreateItem}
          noValidate
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-3.5 [&_label>span:first-child]:mb-1.5">
            <div className="relative flex items-center gap-4">
              <div className="shrink-0">
                <Visual
                  src={draft.image || undefined}
                  label={
                    draft.image
                      ? `${draft.name || "New item"} preview`
                      : "Item photo preview"
                  }
                  icon={ImagePlus}
                  iconSize={26}
                  framing={draft.thumbnailFraming}
                  className={cx(
                    "size-28 rounded-2xl border border-dashed border-line bg-elev",
                    isCutoutImage(draft.image) && "em-product em-product--cutout",
                  )}
                />
              </div>
              {draft.image && (
                <button
                  type="button"
                  disabled={submitting}
                  title="Open background removal studio"
                  aria-label="Open background removal studio"
                  onClick={() =>
                    setStudioSession({
                      kind: "reopen",
                      imageSrc: draft.image,
                      framing: draft.thumbnailFraming,
                      snapshot: savedStudioSnapshot,
                    })
                  }
                  onPointerEnter={prefetchStudio}
                  onFocus={prefetchStudio}
                  className="absolute top-0 right-0 z-10 flex size-6 items-center justify-center rounded-md border border-line bg-panel/90 text-foreground shadow-sm backdrop-blur-xs transition-colors hover:bg-elev disabled:pointer-events-none disabled:opacity-50"
                >
                  <Maximize2 className="size-3.5" aria-hidden />
                </button>
              )}
              <div className="min-w-0 flex-1 space-y-2 pr-8">
                <div>
                  <p className="text-[14px] font-semibold text-foreground">
                    Add event asset photo
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Use a clear, well-lit image, up to 5MB.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    icon={Upload}
                    disabled={submitting}
                    onPointerEnter={prefetchStudio}
                    onFocus={prefetchStudio}
                    onClick={() => {
                      prefetchStudio()
                      fileInputRef.current?.click()
                    }}
                    className="h-8 px-3 text-xs"
                  >
                    {draft.image ? "Change photo" : "Upload photo"}
                  </Button>
                  {draft.image && (
                    <Button
                      type="button"
                      variant="ghost"
                      icon={Trash2}
                      disabled={submitting}
                      onClick={() => {
                        updateField("image", "")
                        updateField("thumbnailFraming", undefined)
                        setSavedStudioSnapshot(null)
                      }}
                      className="h-8 px-2.5 text-xs"
                    >
                      Remove
                    </Button>
                  )}
                </div>
                <input
                  ref={fileInputRef}
                  hidden
                  type="file"
                  accept="image/*"
                  aria-label="Upload item photo"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ""
                    void handlePhotoUpload(file)
                  }}
                />
                <FieldError id="inv-err-image" text={errors.image} />
              </div>
            </div>

            <div className="border-t border-line" />

            <div className="space-y-3">
              <div>
                <Field label="Item name">
                  <Input
                    id="inv-item-name"
                    value={draft.name}
                    maxLength={120}
                    placeholder="e.g. Fluted Glass Hurricane Vase"
                    aria-invalid={!!errors.name || undefined}
                    aria-describedby={errors.name ? "inv-err-name" : undefined}
                    className={cx(errors.name && "border-red-400")}
                    onChange={(e) => updateField("name", e.target.value)}
                  />
                </Field>
                <FieldError id="inv-err-name" text={errors.name} />
              </div>

              <div>
                <Field label="Category">
                  <div className="relative">
                    <SearchableDropdown
                      aria-label="Category"
                      value={draft.category}
                      onChange={(value) => updateField("category", value)}
                      options={modalCategories.map((cat) => ({
                        value: cat,
                        label: cat,
                      }))}
                      placeholder="Select category"
                      searchPlaceholder="Search categories…"
                      emptyMessage="No categories found"
                      listClassName="max-h-45"
                      renderFooter={(closeDropdown) => (
                        <div className="flex items-center justify-between gap-2 px-1 py-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              closeDropdown()
                              setAddingCategory(true)
                              setNewCategoryName("")
                              setNewCategoryError("")
                            }}
                            className="cursor-pointer bg-transparent px-2 py-1.5 text-left text-xs font-medium text-foreground outline-none transition-colors hover:text-foreground/75 focus-visible:underline"
                          >
                            + Add category
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              closeDropdown()
                              openManageCategoriesModal()
                            }}
                            className="cursor-pointer bg-transparent px-2 py-1.5 text-right text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:underline"
                          >
                            Manage categories
                          </button>
                        </div>
                      )}
                      className={cx(
                        fieldCls,
                        "appearance-none pr-9 text-left",
                        errors.category && "border-red-400",
                      )}
                    />
                    <ChevronDown
                      size={16}
                      aria-hidden
                      className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                    />
                  </div>
                </Field>
                {addingCategory && (
                  <div className="mt-2 space-y-1.5 rounded-lg border border-line bg-elev/30 p-2.5">
                    <div className="flex items-center gap-2">
                      <Input
                        value={newCategoryName}
                        onChange={(e) => {
                          setNewCategoryName(e.target.value)
                          if (newCategoryError) setNewCategoryError("")
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault()
                            handleSaveCategory()
                          } else if (e.key === "Escape") {
                            e.preventDefault()
                            setAddingCategory(false)
                            setNewCategoryName("")
                            setNewCategoryError("")
                          }
                        }}
                        placeholder="New category name"
                        aria-label="New category name"
                        aria-invalid={!!newCategoryError || undefined}
                        aria-describedby={
                          newCategoryError ? "inv-err-new-category" : undefined
                        }
                        className={cx(
                          "h-9! text-xs!",
                          newCategoryError && "border-red-400",
                        )}
                        autoFocus
                      />
                      <Button
                        type="button"
                        onClick={handleSaveCategory}
                        className="h-9 shrink-0 px-3 text-xs"
                      >
                        Save
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setAddingCategory(false)
                          setNewCategoryName("")
                          setNewCategoryError("")
                        }}
                        className="h-9 shrink-0 px-3 text-xs"
                      >
                        Cancel
                      </Button>
                    </div>
                    <FieldError
                      id="inv-err-new-category"
                      text={newCategoryError}
                    />
                  </div>
                )}
                <FieldError id="inv-err-category" text={errors.category} />
              </div>

              <div>
                <Field label="Description">
                  <textarea
                    id="inv-item-description"
                    rows={2}
                    value={draft.description}
                    placeholder="Describe styling notes, condition details, or handling guidance…"
                    className={cx(textareaCls, "!min-h-16 h-16 resize-y")}
                    onChange={(e) => updateField("description", e.target.value)}
                  />
                </Field>
              </div>
            </div>

            <div className="border-t border-line" />

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Field label="Height">
                  <div className="relative">
                    <Input
                      id="inv-item-height"
                      type="number"
                      min={0}
                      step="any"
                      value={draft.height}
                      placeholder="0"
                      aria-invalid={!!errors.height || undefined}
                      aria-describedby={
                        errors.height ? "inv-err-height" : undefined
                      }
                      className={cx("pr-10", errors.height && "border-red-400")}
                      onChange={(e) => updateField("height", e.target.value)}
                    />
                    <span
                      aria-hidden
                      className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground"
                    >
                      cm
                    </span>
                  </div>
                </Field>
                <FieldError id="inv-err-height" text={errors.height} />
              </div>

              <div>
                <Field label="Width">
                  <div className="relative">
                    <Input
                      id="inv-item-width"
                      type="number"
                      min={0}
                      step="any"
                      value={draft.width}
                      placeholder="0"
                      aria-invalid={!!errors.width || undefined}
                      aria-describedby={
                        errors.width ? "inv-err-width" : undefined
                      }
                      className={cx("pr-10", errors.width && "border-red-400")}
                      onChange={(e) => updateField("width", e.target.value)}
                    />
                    <span
                      aria-hidden
                      className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground"
                    >
                      cm
                    </span>
                  </div>
                </Field>
                <FieldError id="inv-err-width" text={errors.width} />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Field label="Material">
                  <Input
                    id="inv-item-material"
                    value={draft.material}
                    placeholder="e.g. Hand-blown glass, brushed brass"
                    className="placeholder:truncate"
                    onChange={(e) => updateField("material", e.target.value)}
                  />
                </Field>
              </div>

              <div>
                <Field label="Color">
                  <Input
                    id="inv-item-color"
                    value={draft.color}
                    placeholder="e.g. Warm champagne gold"
                    className="placeholder:truncate"
                    onChange={(e) => updateField("color", e.target.value)}
                  />
                </Field>
              </div>
            </div>

            <div className="border-t border-line" />

            <div className="grid gap-3 sm:grid-cols-2">
              {editingAssetId && (
                <div>
                  <Field label="Available Stock">
                    <Input
                      id="inv-item-available-stock"
                      type="number"
                      min={0}
                      step={1}
                      value={draft.availableStock}
                      placeholder="0"
                      aria-invalid={!!errors.availableStock || undefined}
                      aria-describedby={
                        errors.availableStock
                          ? "inv-err-available-stock"
                          : undefined
                      }
                      className={cx(errors.availableStock && "border-red-400")}
                      onChange={(e) =>
                        updateField("availableStock", e.target.value)
                      }
                    />
                  </Field>
                  <FieldError
                    id="inv-err-available-stock"
                    text={errors.availableStock}
                  />
                </div>
              )}

              <div>
                <Field label={editingAssetId ? "Total Stock" : "Stock"}>
                  <Input
                    id="inv-item-stock"
                    type="number"
                    min={0}
                    step={1}
                    value={draft.stock}
                    placeholder="0"
                    aria-invalid={!!errors.stock || undefined}
                    aria-describedby={errors.stock ? "inv-err-stock" : undefined}
                    className={cx(errors.stock && "border-red-400")}
                    onChange={(e) => updateField("stock", e.target.value)}
                  />
                </Field>
                <FieldError id="inv-err-stock" text={errors.stock} />
              </div>

              {editingAssetId &&
                editingBaseline &&
                (draft.stock.trim() !== String(editingBaseline.totalStock) ||
                  draft.availableStock.trim() !==
                  String(editingBaseline.availableStock)) && (
                  <div className="sm:col-span-2">
                    <Field label="Reason for adjustment">
                      <Input
                        id="inv-item-adjustment-reason"
                        value={draft.adjustmentReason}
                        placeholder="Explain why total or available stock changed"
                        aria-invalid={!!errors.adjustmentReason || undefined}
                        aria-describedby={
                          errors.adjustmentReason
                            ? "inv-err-adjustment-reason"
                            : undefined
                        }
                        className={cx(
                          errors.adjustmentReason && "border-red-400",
                        )}
                        onChange={(e) =>
                          updateField("adjustmentReason", e.target.value)
                        }
                      />
                    </Field>
                    <FieldError
                      id="inv-err-adjustment-reason"
                      text={errors.adjustmentReason}
                    />
                  </div>
                )}

              <div className={editingAssetId ? "sm:col-span-2" : undefined}>
                <span className="mb-1.5 block text-[14px] font-semibold text-foreground">
                  Primary vendor
                </span>
                <div className="relative">
                  <SearchableDropdown
                    aria-label="Primary vendor"
                    value={draft.primaryVendorId}
                    onChange={(value) => updateField("primaryVendorId", value)}
                    options={supplierOptions}
                    placeholder="Select primary vendor"
                    searchPlaceholder="Search supplier name or type..."
                    emptyMessage="No matching suppliers."
                    className={cx(
                      fieldCls,
                      "appearance-none pr-9 text-left",
                      errors.primaryVendorId && "border-red-400",
                    )}
                  />
                  <ChevronDown
                    size={16}
                    aria-hidden
                    className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  />
                </div>
                <FieldError id="inv-err-vendor" text={errors.primaryVendorId} />
              </div>
            </div>

            {submitError && (
              <div
                role="alert"
                className="rounded-lg border border-red-400/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-400"
              >
                {submitError}
              </div>
            )}
          </div>

          <div
            className={cx(
              "flex shrink-0 items-center gap-2.5 border-t border-line bg-card px-5 py-3",
              editingAssetId ? "justify-between" : "justify-end",
            )}
          >
            {editingAssetId && (
              <Button
                type="button"
                variant="ghost"
                icon={Trash2}
                disabled={submitting || deleting || Boolean(studioSession)}
                onClick={openDeleteConfirm}
                className="bg-transparent! text-danger! hover:bg-danger/10! hover:text-danger!"
              >
                Delete asset
              </Button>
            )}
            <div className="flex items-center gap-2.5">
              <Button
                type="button"
                variant="outline"
                disabled={submitting || deleting}
                onClick={closeAddModal}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  submitting ||
                  deleting ||
                  Boolean(studioSession) ||
                  Boolean(
                    editingAssetId &&
                    editingBaseline &&
                    (draft.stock.trim() !== String(editingBaseline.totalStock) ||
                      draft.availableStock.trim() !==
                      String(editingBaseline.availableStock)) &&
                    !draft.adjustmentReason.trim(),
                  )
                }
              >
                {submitting
                  ? "Saving…"
                  : editingAssetId
                    ? "Save changes"
                    : "Save item"}
              </Button>
            </div>
          </div>
        </form>
      </Modal>

      <Modal
        open={manageCategoriesOpen}
        onClose={closeManageCategoriesModal}
        title={pendingDeleteCategory ? "Delete category" : "Manage categories"}
        compact
        panelClassName="pb-3!"
      >
        {pendingDeleteCategory ? (
          (() => {
            const inUseCount = getCategoryAssetCount(pendingDeleteCategory)
            const replacementOptions = modalCategories.filter(
              (cat) =>
                cat.trim().toLowerCase() !==
                pendingDeleteCategory.trim().toLowerCase(),
            )
            return (
              <div className="space-y-4 text-xs">
                {inUseCount > 0 ? (
                  <>
                    <p className="text-muted-foreground">
                      <strong className="text-foreground">
                        {pendingDeleteCategory}
                      </strong>{" "}
                      is currently used by{" "}
                      <strong className="text-foreground">
                        {inUseCount} {inUseCount === 1 ? "asset" : "assets"}
                      </strong>
                      . Choose a replacement category before confirming.
                    </p>

                    {replacementOptions.length > 0 ? (
                      <Field label="Replacement category">
                        <div className="relative">
                          <SearchableDropdown
                            aria-label="Replacement category"
                            value={replacementCategory}
                            onChange={(value) => {
                              setReplacementCategory(value)
                              if (manageCategoryError) setManageCategoryError("")
                            }}
                            options={replacementOptions.map((cat) => ({
                              value: cat,
                              label: cat,
                            }))}
                            placeholder="Select replacement category"
                            searchPlaceholder="Search categories…"
                            emptyMessage="No categories found"
                            className={cx(
                              fieldCls,
                              "appearance-none pr-9 text-left",
                            )}
                          />
                          <ChevronDown
                            size={16}
                            aria-hidden
                            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                          />
                        </div>
                      </Field>
                    ) : (
                      <div
                        role="alert"
                        className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-amber-600 dark:text-amber-400"
                      >
                        Add another category before deleting the only category in use.
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-muted-foreground">
                    Delete{" "}
                    <strong className="text-foreground">
                      {pendingDeleteCategory}
                    </strong>
                    ? No assets currently use this category.
                  </p>
                )}

                {manageCategoryError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-400/40 bg-red-500/10 px-3 py-2.5 text-red-400"
                  >
                    {manageCategoryError}
                  </div>
                )}

                <div className="flex justify-end gap-2 border-t border-line pt-2.5">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setPendingDeleteCategory(null)
                      setReplacementCategory("")
                      setManageCategoryError("")
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    icon={Trash2}
                    disabled={
                      inUseCount > 0 &&
                      (!replacementCategory || replacementOptions.length === 0)
                    }
                    onClick={handleConfirmDeleteCategory}
                    className="border-transparent bg-danger! text-white! hover:bg-danger/90!"
                  >
                    Confirm delete
                  </Button>
                </div>
              </div>
            )
          })()
        ) : (
          <div className="space-y-3 text-xs">
            <div className="relative">
              <Search
                size={15}
                aria-hidden
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={manageCategorySearch}
                onChange={(e) => setManageCategorySearch(e.target.value)}
                placeholder="Search categories…"
                aria-label="Search categories"
                className="h-9! pl-9 text-xs!"
              />
            </div>

            <div className="max-h-72 overflow-y-auto divide-y divide-line rounded-lg border border-line bg-fg/[0.02]">
              {modalCategories
                .filter((cat) =>
                  cat
                    .toLowerCase()
                    .includes(manageCategorySearch.trim().toLowerCase()),
                )
                .map((cat) => {
                  const count = getCategoryAssetCount(cat)
                  return (
                    <div
                      key={cat}
                      className="flex items-center justify-between gap-2 px-3 py-2"
                    >
                      <span className="min-w-0 truncate text-sm font-medium text-foreground">
                        {cat}
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="tabular-nums text-xs text-muted-foreground">
                          {count} {count === 1 ? "asset" : "assets"}
                        </span>
                        <button
                          type="button"
                          aria-label={`Delete ${cat}`}
                          onClick={() => {
                            setPendingDeleteCategory(cat)
                            setReplacementCategory("")
                            setManageCategoryError("")
                          }}
                          className="grid size-7 place-items-center rounded-md text-muted-foreground/70 transition-colors hover:bg-danger/10 hover:text-danger focus-visible:outline-2 focus-visible:outline-fg/30"
                        >
                          <Trash2 size={14} aria-hidden />
                        </button>
                      </div>
                    </div>
                  )
                })}
              {modalCategories.filter((cat) =>
                cat
                  .toLowerCase()
                  .includes(manageCategorySearch.trim().toLowerCase()),
              ).length === 0 && (
                  <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                    No categories found
                  </div>
                )}
            </div>

            <div className="flex justify-end border-t border-line pt-2.5">
              <Button
                type="button"
                variant="outline"
                onClick={closeManageCategoriesModal}
              >
                Done
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={deleteConfirmOpen && Boolean(editingAsset)}
        onClose={() => {
          if (!deleting) setDeleteConfirmOpen(false)
        }}
        title="Delete asset"
      >
        {editingAsset && (
          <div className="space-y-4 text-xs">
            <p className="text-muted-foreground">
              Permanently remove{" "}
              <strong className="text-foreground">{editingAsset.name}</strong>{" "}
              from active warehouse inventory? Historical acquisition, incident,
              and closed event records will be preserved.
            </p>

            <div className="space-y-1.5 rounded-lg border border-line bg-fg/[0.02] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Asset Name</span>
                <strong className="text-foreground">{editingAsset.name}</strong>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Asset ID</span>
                <span className="font-mono text-foreground">
                  {editingAsset.assetId}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Current Stock</span>
                <span className="font-mono text-foreground">
                  {editingAsset.totalStock} total ({editingAsset.availableStock}{" "}
                  available)
                </span>
              </div>
            </div>

            {((deleteEvaluation && !deleteEvaluation.canDelete) || deleteError) && (
              <div
                role="alert"
                className="rounded-lg border border-red-400/40 bg-red-500/10 px-3 py-2.5 text-red-400"
              >
                {deleteError || deleteEvaluation?.reason}
              </div>
            )}

            <div className="flex justify-end gap-2.5 border-t border-line pt-3">
              <Button
                type="button"
                variant="outline"
                disabled={deleting}
                onClick={() => setDeleteConfirmOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                icon={Trash2}
                disabled={
                  deleting ||
                  Boolean(deleteEvaluation && !deleteEvaluation.canDelete)
                }
                onClick={handleConfirmDelete}
                className="border-transparent bg-danger! text-white! hover:bg-danger/90!"
              >
                {deleting ? "Deleting…" : "Confirm delete"}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {selectedAsset && (
        <AssetDetailsModal
          item={selectedAsset}
          storeState={state}
          onEdit={openEditModal}
          onClose={() => setSelectedAssetId(null)}
        />
      )}

      {studioSession && (
        <Suspense
          fallback={
            <StudioLoadingDialog onCancel={() => setStudioSession(null)} />
          }
        >
          <BackgroundRemovalStudioModal
            initialFile={
              studioSession.kind === "file" ? studioSession.file : undefined
            }
            reopenData={
              studioSession.kind === "reopen" ? studioSession : undefined
            }
            assetName={draft.name}
            onApply={({ dataUrl, framing, snapshot }) => {
              updateField("image", dataUrl)
              updateField("thumbnailFraming", framing)
              setSavedStudioSnapshot(snapshot)
              setStudioSession(null)
            }}
            onCancel={() => {
              setStudioSession(null)
            }}
          />
        </Suspense>
      )}
    </div>
  )
}
