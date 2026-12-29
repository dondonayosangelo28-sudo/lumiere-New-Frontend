import { useEffect, useRef, useState, type FormEvent } from "react"
import {
  Boxes,
  Check,
  ChevronDown,
  CircleAlert,
  ImagePlus,
  PackageOpen,
  Pencil,
  Plus,
  Upload,
  Users,
  X,
} from "lucide-react"
import Modal from "../../../components/overlay/Modal"
import { Badge, Button, Field, Input, cx } from "../../../components/ui/ui"
import { fieldCls, ghostBtn } from "../../../components/admin/AdminKit"
import SearchableDropdown from "../../../components/ui/SearchableDropdown"
import { getEventManagerVendorList, useOperationsStore } from "../../../operations/store"
import { calculateGuestBasedEventStaffing } from "../../../operations/staffing-calculator"
import { coverFromFile } from "../mood-board/theme-boards"
import { validateAssetPhotoFile } from "../../warehouse/background-removal/studio-image"
import {
  assets,
  displayDate,
  type Availability,
  type Brief,
  type CustomItemRequirement,
  type Rental,
} from "../model"
import { previewStudio } from "../preview-data"
import RentalEntry from "../rentals/RentalEntry"
import { addEventSupplier, isSupplierAdded, rentalDisplay } from "../rentals/event-rentals"
import { rentalCatalogOptions } from "../rentals/rental-catalog"
import {
  FieldError,
  Visual,
  datePart,
  textareaCls,
  type StudioUser,
} from "../shared"
import {
  evaluateStockRequestStatus,
  stockConfirmationKey,
  stockThreshold,
  stockWarning,
  type StockRequestReviewState,
} from "../stock-policy"
import StepHead from "./StepHead"

export function AssetStep({
  brief,
  update,
  avail,
  readOnly,
  user,
  savedId,
  savedRentals,
  onSaveVendorNote,
}: {
  brief: Brief
  update: (p: Partial<Brief>) => void
  avail: Availability[]
  readOnly: boolean
  user: StudioUser
  savedId?: string
  savedRentals?: Rental[]
  onSaveVendorNote?: () => Promise<boolean>
}) {
  const [rental, setRental] = useState("")
  const [rentalError, setRentalError] = useState("")
  const [requestPrompt, setRequestPrompt] = useState<{
    id: string
    quantity: number
    available: number
    shortage: number
    review?: Extract<StockRequestReviewState, { state: "needs_review" }>
  } | null>(null)
  const [pendingRemoval, setPendingRemoval] = useState<{
    kind: "asset" | "custom" | "rental"
    id: string
    name: string
  } | null>(null)
  const [localPickerRequest, setLocalPickerRequest] = useState(0)
  const [pick, setPick] = useState("")
  const [sameDay, setSameDay] = useState<number | null>(null)
  const day = datePart(brief.start)

  useEffect(() => {
    let live = true
    if (!day) {
      setSameDay(null)
      return
    }
    previewStudio(user)
      .then(
        (all) =>
          live &&
          setSameDay(
            all.filter(
              (p) =>
                p.status === "approved" &&
                p.id !== savedId &&
                datePart(p.brief.start) === day,
            ).length,
          ),
      )
      .catch(() => live && setSameDay(null))
    return () => {
      live = false
    }
  }, [day, savedId, user])

  const setQty = (id: string, n: number, confirmed = false) => {
    const usedOnBoard = brief.requirements.find((r) => r.assetId === id)?.boardQuantity ?? 0
    const quantity = Math.max(usedOnBoard, 1, Math.min(9999, Math.round(n) || 1))
    const available = avail.find((entry) => entry.assetId === id)?.available
    const stockConfirmation = confirmed && available !== undefined ? stockConfirmationKey(brief, id, quantity, available) : undefined
    const exists = brief.requirements.some((r) => r.assetId === id)
    update({
      requirements: exists
        ? brief.requirements.map((r) =>
          r.assetId === id ? { ...r, quantity, manualQuantity: quantity, stockConfirmation } : r,
        )
        : [...brief.requirements, { assetId: id, quantity, manualQuantity: quantity, stockConfirmation }].sort(
          (a, b) =>
            assets.findIndex((x) => x.id === a.assetId) -
            assets.findIndex((x) => x.id === b.assetId),
        ),
    })
  }
  const removeReq = (id: string) =>
    update({ requirements: brief.requirements.filter((r) => r.assetId !== id) })
  const setRentals = (rentals: Rental[]) => update({ rentals })
  const patchRental = (id: string, p: Partial<Rental>) =>
    setRentals(brief.rentals.map((x) => (x.id === id ? { ...x, ...p } : x)))

  const opsState = useOperationsStore()
  const activeCatalogVendors = getEventManagerVendorList(opsState.vendors)
  const warehouseOrder = savedId
    ? opsState.orderRequests.find((o) => o.eventId === savedId)
    : undefined
  const fabricationStatus = new Map(
    opsState.fabricationJobs
      .filter((job) => job.eventId === warehouseOrder?.eventId)
      .map((job) => [job.customItemId, job.status]),
  )
  const customItems = brief.customItems ?? []
  const setCustomItems = (next: CustomItemRequirement[]) => update({ customItems: next })
  const [newCustomOpen, setNewCustomOpen] = useState(false)
  const [editingCustomId, setEditingCustomId] = useState<string | null>(null)
  const customFileInputRef = useRef<HTMLInputElement>(null)
  const [customImageError, setCustomImageError] = useState("")
  const [customImageUploading, setCustomImageUploading] = useState(false)
  const [customTouched, setCustomTouched] = useState<Record<string, boolean>>({})
  const [customSubmitted, setCustomSubmitted] = useState(false)
  const [customDraft, setCustomDraft] = useState({
    name: "",
    quantity: "1",
    heightCm: "",
    widthCm: "",
    depthCm: "",
    materials: "",
    colors: "",
    finish: "",
    instructions: "",
    referenceImages: [] as string[],
  })

  const validateCustomDraft = (d: typeof customDraft) => {
    const errors: Record<string, string> = {}
    if (d.referenceImages.length === 0) {
      errors.images = "Upload at least one valid reference photo."
    }
    if (!d.name.trim()) {
      errors.name = "Enter a custom item name."
    }
    const qtyNum = Number(d.quantity.trim())
    if (!d.quantity.trim() || !Number.isInteger(qtyNum) || qtyNum < 1) {
      errors.quantity = "Enter a positive whole number."
    }
    const checkPositiveMeasure = (val: string, label: string) => {
      const trimmed = val.trim()
      if (!trimmed) return ""
      const n = Number(trimmed)
      if (!Number.isFinite(n) || n <= 0) {
        return `Enter a positive ${label.toLowerCase()}.`
      }
      return ""
    }
    const hErr = checkPositiveMeasure(d.heightCm, "height")
    if (hErr) errors.heightCm = hErr
    const wErr = checkPositiveMeasure(d.widthCm, "width")
    if (wErr) errors.widthCm = wErr
    const dErr = checkPositiveMeasure(d.depthCm, "depth")
    if (dErr) errors.depthCm = dErr
    if (!d.materials.trim()) errors.materials = "Enter materials."
    if (!d.colors.trim()) errors.colors = "Enter color."
    if (!d.finish.trim()) errors.finish = "Enter finish."
    if (!d.instructions.trim()) errors.instructions = "Enter build instructions."
    return errors
  }

  const customValidationErrors = validateCustomDraft(customDraft)
  const isCustomDraftValid = Object.keys(customValidationErrors).length === 0
  const showFieldErr = (key: string) =>
    customSubmitted || customTouched[key] ? customValidationErrors[key] : undefined

  const resetCustomDraft = () => {
    setCustomDraft({
      name: "",
      quantity: "1",
      heightCm: "",
      widthCm: "",
      depthCm: "",
      materials: "",
      colors: "",
      finish: "",
      instructions: "",
      referenceImages: [],
    })
    setCustomImageError("")
    setCustomTouched({})
    setCustomSubmitted(false)
    setCustomImageUploading(false)
  }

  const closeCustomModal = () => {
    if (customImageUploading) return
    setNewCustomOpen(false)
    setEditingCustomId(null)
    resetCustomDraft()
  }

  const openEditCustomModal = (ci: CustomItemRequirement) => {
    if (readOnly) return
    const hMatch = ci.dimensions.match(/(\d+(?:\.\d+)?)\s*cm\s*H\b/i)
    const wMatch = ci.dimensions.match(/(\d+(?:\.\d+)?)\s*cm\s*W\b/i)
    const dMatch = ci.dimensions.match(/(\d+(?:\.\d+)?)\s*cm\s*D\b/i)
    const hasLabeled = Boolean(hMatch || wMatch || dMatch)
    const parsedDims = hasLabeled ? [] : (ci.dimensions.match(/\d+(?:\.\d+)?/g) ?? [])
    setEditingCustomId(ci.id)
    setCustomDraft({
      name: ci.name,
      quantity: String(ci.quantity),
      heightCm:
        ci.heightCm != null ? String(ci.heightCm) : (hMatch?.[1] ?? parsedDims[0] ?? ""),
      widthCm:
        ci.widthCm != null ? String(ci.widthCm) : (wMatch?.[1] ?? parsedDims[1] ?? ""),
      depthCm:
        ci.depthCm != null ? String(ci.depthCm) : (dMatch?.[1] ?? parsedDims[2] ?? ""),
      materials: ci.materials,
      colors: ci.colors,
      finish: ci.finish,
      instructions: ci.instructions,
      referenceImages: [...(ci.referenceImages ?? [])],
    })
    setCustomImageError("")
    setCustomTouched({})
    setCustomSubmitted(false)
    setCustomImageUploading(false)
    setNewCustomOpen(true)
  }

  const MAX_REFERENCE_PHOTOS = 5

  const handleCustomImagesUpload = async (files: FileList | null) => {
    if (!files || files.length === 0 || readOnly) return
    setCustomImageError("")
    setCustomTouched((prev) => ({ ...prev, images: true }))
    const remainingSlots = Math.max(
      0,
      MAX_REFERENCE_PHOTOS - customDraft.referenceImages.length,
    )
    if (remainingSlots === 0) {
      setCustomImageError(
        `Maximum of ${MAX_REFERENCE_PHOTOS} reference photos reached. Remove a photo to upload another.`,
      )
      if (customFileInputRef.current) customFileInputRef.current.value = ""
      return
    }
    if (files.length > remainingSlots) {
      setCustomImageError(
        remainingSlots === 1
          ? `You can add 1 more reference photo (${MAX_REFERENCE_PHOTOS} max). Please select fewer images.`
          : `You can add ${remainingSlots} more reference photos (${MAX_REFERENCE_PHOTOS} max). Please select fewer images.`,
      )
      if (customFileInputRef.current) customFileInputRef.current.value = ""
      return
    }
    setCustomImageUploading(true)
    const added: string[] = []
    try {
      for (const file of Array.from(files)) {
        validateAssetPhotoFile(file)
        const compressed = await coverFromFile(file)
        added.push(compressed)
      }
      setCustomDraft((prev) => ({
        ...prev,
        referenceImages: [...prev.referenceImages, ...added],
      }))
    } catch (err) {
      if (added.length > 0) {
        setCustomDraft((prev) => ({
          ...prev,
          referenceImages: [...prev.referenceImages, ...added],
        }))
      }
      setCustomImageError(
        err instanceof Error ? err.message : "Could not process selected image.",
      )
    } finally {
      setCustomImageUploading(false)
      if (customFileInputRef.current) customFileInputRef.current.value = ""
    }
  }

  const saveCustomItem = (e?: FormEvent) => {
    e?.preventDefault()
    if (readOnly || customImageUploading) return
    setCustomSubmitted(true)
    if (!isCustomDraftValid) return

    const parseOptionalMeasure = (val: string): number | undefined => {
      const trimmed = val.trim()
      if (!trimmed) return undefined
      const n = Number(trimmed)
      return Number.isFinite(n) && n > 0 ? n : undefined
    }
    const heightCm = parseOptionalMeasure(customDraft.heightCm)
    const widthCm = parseOptionalMeasure(customDraft.widthCm)
    const depthCm = parseOptionalMeasure(customDraft.depthCm)
    const dimParts = [
      heightCm !== undefined ? `${heightCm} cm H` : null,
      widthCm !== undefined ? `${widthCm} cm W` : null,
      depthCm !== undefined ? `${depthCm} cm D` : null,
    ].filter((part): part is string => part !== null)
    const fields = {
      name: customDraft.name.trim(),
      quantity: Number(customDraft.quantity.trim()),
      dimensions: dimParts.length > 0 ? dimParts.join(" × ") : "Not specified",
      heightCm,
      widthCm,
      depthCm,
      materials: customDraft.materials.trim(),
      colors: customDraft.colors.trim(),
      finish: customDraft.finish.trim(),
      instructions: customDraft.instructions.trim(),
      referenceImages: customDraft.referenceImages,
    }
    if (editingCustomId) {
      setCustomItems(
        customItems.map((ci) =>
          ci.id === editingCustomId ? { ...ci, ...fields } : ci,
        ),
      )
    } else {
      setCustomItems([
        ...customItems,
        {
          id: `cust-${crypto.randomUUID().slice(0, 8)}`,
          ...fields,
        },
      ])
    }
    setEditingCustomId(null)
    resetCustomDraft()
    setNewCustomOpen(false)
  }

  const open = assets.filter(
    (a) => !brief.requirements.some((r) => r.assetId === a.id),
  )
  const datesKnown = !!brief.start && !!brief.end
  const hasGuestCount = Number.isFinite(brief.pax) && brief.pax > 0
  const pax = hasGuestCount ? Math.floor(brief.pax) : 0
  const guestStaffing = calculateGuestBasedEventStaffing(pax)

  return (
    <div className="em-step-grid">
      <div className="min-w-0 space-y-6">
        <section className="em-panel em-step-panel">
          <StepHead
            eyebrow="03 / The practical magic"
            title="The pieces behind the picture."
            description={warehouseOrder
              ? "See what Warehouse allocated after approval and what still needs to be sourced."
              : "Preview stock availability. Approval automatically allocates available stock."}
          />
          {!datesKnown && (
            <p className="mt-3 flex items-center gap-2 text-[13px] text-muted-foreground">
              <CircleAlert size={14} aria-hidden /> Add start and end times to
              check against approved events.
            </p>
          )}
          {!readOnly && (
            <div className="em-pick-row">
              <div className="relative min-w-0 flex-1">
                <SearchableDropdown
                  openRequest={localPickerRequest}
                  aria-label="Choose a piece from the library"
                  value={pick}
                  onChange={setPick}
                  disabled={open.length === 0}
                  placeholder={open.length ? "Choose a piece from the library" : "Every library piece is in the plan"}
                  options={open.map((a) => ({ value: a.id, label: `${a.name} · ${a.category}` }))}
                  className={cx(fieldCls, "appearance-none pr-9 text-left")}
                />
                <ChevronDown
                  size={16}
                  aria-hidden
                  className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                />
              </div>
              <button
                type="button"
                className="em-btn em-btn--outline em-btn--sm"
                disabled={!pick}
                onClick={() => {
                  setQty(pick, 1)
                  setPick("")
                }}
              >
                <Plus size={14} strokeWidth={1.5} aria-hidden /> Add asset
              </button>
            </div>
          )}

          <div className="em-req" role="table" aria-label="Asset requirements and stock availability">
            <div className="em-req-head" role="row">
              <span role="columnheader">Asset</span>
              <span role="columnheader">{readOnly ? "Approved requested" : "Requested"}</span>
              <span role="columnheader">{warehouseOrder ? "Allocated" : "Available"}</span>
              <span role="columnheader">Deficit</span>
              <span role="columnheader" className="sr-only">
                Actions
              </span>
            </div>
            {brief.requirements.length === 0 ? (
              <div className="em-req-empty" role="row">
                <span role="cell">
                  <Boxes size={20} strokeWidth={1.5} aria-hidden />
                  Add the company assets this event will need.
                </span>
              </div>
            ) : (
              brief.requirements.map((r) => {
                const a = assets.find((x) => x.id === r.assetId)
                if (!a) return null
                const av = avail.find((x) => x.assetId === a.id)
                const whLine = warehouseOrder?.stockLines.find((s) => s.assetId === a.id)
                const approvedQty = whLine?.approvedRequestedQty ?? r.quantity
                const warning = !warehouseOrder && av ? stockWarning(a.id, r.quantity, av.available) : null
                const short = warehouseOrder
                  ? whLine?.deficitQty ?? 0
                  : av ? Math.max(0, r.quantity - av.available) : 0
                const awaitingAllocation = Boolean(
                  warehouseOrder && !short && (whLine?.allocatedQty ?? 0) < approvedQty,
                )
                const requestReview =
                  !warehouseOrder && av
                    ? evaluateStockRequestStatus(brief, r, av.available)
                    : null
                const renderRequestAction = () => {
                  if (requestReview?.state === "requested") {
                    return <Badge tone="info">Requested</Badge>
                  }
                  if (requestReview?.state === "needs_review" && av) {
                    const reasons = [
                      requestReview.uncoveredShortage > 0
                        ? `+${requestReview.uncoveredShortage} uncovered`
                        : null,
                      requestReview.timingConflict
                        ? `earlier date (${requestReview.newNeededBy})`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                    return (
                      <>
                        <Badge tone="warning">
                          Needs review{reasons ? `: ${reasons}` : ""}
                        </Badge>
                        {!readOnly && (
                          <button
                            type="button"
                            className={ghostBtn}
                            onClick={() =>
                              setRequestPrompt({
                                id: a.id,
                                quantity: r.quantity,
                                available: av.available,
                                shortage: short,
                                review: requestReview,
                              })
                            }
                          >
                            <Pencil size={13} aria-hidden /> Update request
                          </button>
                        )}
                      </>
                    )
                  }
                  if (!readOnly && av) {
                    return (
                      <button
                        type="button"
                        className={ghostBtn}
                        onClick={() =>
                          setRequestPrompt({
                            id: a.id,
                            quantity: r.quantity,
                            available: av.available,
                            shortage: short,
                          })
                        }
                      >
                        <Plus size={14} aria-hidden /> Request
                      </button>
                    )
                  }
                  return null
                }
                return (
                  <div className={cx("em-req-row", warning?.reason === "shortage" && "bg-amber-500/5 ring-1 ring-inset ring-amber-500/25")} role="row" key={a.id}>
                    <span role="cell" className="em-req-asset pl-1">
                      <Visual
                        src={a.image}
                        label={a.name}
                        icon={PackageOpen}
                        className="size-10 shrink-0 rounded-md"
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-[14px] font-medium">
                          {a.name}
                        </span>
                        <span className="block text-[12px] text-muted-foreground tabular-nums">
                          {a.category}{!warehouseOrder && ` · ${a.stock} in stock`}
                        </span>
                        {!!r.boardQuantity && <span className="block text-xs text-muted-foreground">{r.boardQuantity} used on mood board</span>}
                      </span>
                    </span>
                    <span role="cell">
                      {readOnly ? (
                        <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold tabular-nums">
                          {approvedQty} <span className="text-xs font-normal text-muted-foreground">{a.unit}</span>
                        </span>
                      ) : (
                        <Input
                          type="number"
                          min={Math.max(1, r.boardQuantity ?? 0)}
                          max={9999}
                          inputMode="numeric"
                          aria-label={`${a.name} quantity`}
                          value={r.quantity || ""}
                          placeholder="0"
                          onChange={(e) => setQty(a.id, Number(e.target.value))}
                          className="w-20"
                        />
                      )}
                    </span>
                    <span role="cell" className="tabular-nums">
                      <span className="em-req-label" aria-hidden>
                        {warehouseOrder ? "Allocated" : "Available"}{" "}
                      </span>
                      {warehouseOrder ? whLine?.allocatedQty ?? 0 : av?.available ?? "—"}
                    </span>
                    <span role="cell" className="em-req-deficit">
                      <span className="em-req-label" aria-hidden>
                        Deficit{" "}
                      </span>
                      {awaitingAllocation ? (
                        <Badge tone="neutral">Awaiting allocation</Badge>
                      ) : short ? (
                        <>
                          <Badge tone="danger">Short by {short}</Badge>
                          {renderRequestAction()}
                        </>
                      ) : warning?.reason === "low_stock" ? (
                        <Badge tone="warning">Low stock</Badge>
                      ) : r.quantity > 0 ? (
                        <span className="em-req-ok">
                          <Check size={13} strokeWidth={2} aria-hidden /> None
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </span>
                    <span role="cell" className="em-req-remove">
                      {!readOnly && (
                        <button
                          type="button"
                          className="em-icon-btn"
                          onClick={() =>
                            !r.boardQuantity &&
                            setPendingRemoval({ kind: "asset", id: a.id, name: a.name })
                          }
                          disabled={!!r.boardQuantity}
                          title={r.boardQuantity ? "Remove this asset from the mood board first." : `Remove ${a.name}`}
                          aria-label={`Remove ${a.name}`}
                        >
                          <X size={15} strokeWidth={1.5} aria-hidden />
                        </button>
                      )}
                    </span>
                  </div>
                )
              })
            )}
          </div>
          <div className="em-req-foot">
            <span>Includes one preparation day and one return day.</span>
          </div>
        </section>

        <section className="em-panel em-step-panel">
          <StepHead
            eyebrow="Custom fabrication"
            title="Custom-built structures & bespoke pieces"
            description="Register custom items under the same event Asset Plan with dimensions, reference imagery, materials, colors, finish, and build instructions for Warehouse production verification."
            actions={
              !readOnly ? (
                <Button
                  type="button"
                  variant="outline"
                  icon={Plus}
                  onClick={() => {
                    setEditingCustomId(null)
                    resetCustomDraft()
                    setNewCustomOpen(true)
                  }}
                >
                  Add custom item
                </Button>
              ) : undefined
            }
          />

          <Modal
            open={!readOnly && newCustomOpen}
            onClose={closeCustomModal}
            title={editingCustomId ? "Edit Custom Item" : "Add Custom Item"}
            panelClassName="w-full max-w-[460px] !p-0 flex flex-col !overflow-hidden [&>div:first-child]:px-5 [&>div:first-child]:pt-3.5 [&>div:first-child]:pb-3 [&>div:first-child]:!mb-0 [&>div:first-child]:border-b [&>div:first-child]:border-line [&>div:first-child]:shrink-0"
          >
            <form onSubmit={saveCustomItem} noValidate className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-5 py-3.5 [&_label>span:first-child]:mb-1.5">
                {/* Top Photo Upload Block (matches Add New Item) */}
                <div className="space-y-2.5">
                  <div className="flex items-center gap-4">
                    <div className="shrink-0">
                      <Visual
                        src={customDraft.referenceImages[0] || undefined}
                        label={
                          customDraft.referenceImages.length > 0
                            ? `${customDraft.name || "Custom item"} preview`
                            : "Reference photo preview"
                        }
                        icon={ImagePlus}
                        iconSize={26}
                        className="size-28 rounded-2xl border border-dashed border-line bg-elev"
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-2">
                      <div>
                        <p className="text-[14px] font-semibold text-foreground">
                          Reference photos
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          Upload one or more clear images (PNG, JPEG, WebP, up to 5MB).
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          ref={customFileInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          multiple
                          disabled={customDraft.referenceImages.length >= MAX_REFERENCE_PHOTOS}
                          aria-label="Upload reference photos"
                          className="sr-only"
                          onChange={(e) => void handleCustomImagesUpload(e.target.files)}
                        />
                        <Button
                          type="button"
                          variant="outline"
                          icon={Upload}
                          disabled={
                            customImageUploading ||
                            customDraft.referenceImages.length >= MAX_REFERENCE_PHOTOS
                          }
                          onClick={() => customFileInputRef.current?.click()}
                          className="h-8 px-3 text-xs"
                        >
                          {customImageUploading
                            ? "Processing…"
                            : customDraft.referenceImages.length > 0
                              ? "Add more photos"
                              : "Upload photos"}
                        </Button>
                      </div>
                    </div>
                  </div>

                  <FieldError
                    id="em-custom-img-err"
                    text={customImageError || showFieldErr("images")}
                    reserveSpace
                  />

                  {customDraft.referenceImages.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {customDraft.referenceImages.map((src, idx) => (
                        <div key={`${idx}-${src.slice(0, 24)}`} className="relative">
                          <Visual
                            src={src}
                            label={`Reference photo ${idx + 1}`}
                            className="size-16 rounded-xl border border-line bg-elev"
                          />
                          <button
                            type="button"
                            aria-label={`Remove reference image ${idx + 1}`}
                            onClick={() => {
                              setCustomImageError("")
                              setCustomTouched((prev) => ({ ...prev, images: true }))
                              setCustomDraft((prev) => ({
                                ...prev,
                                referenceImages: prev.referenceImages.filter((_, i) => i !== idx),
                              }))
                            }}
                            className="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full border border-line bg-card text-foreground shadow-sm hover:bg-elev"
                          >
                            <X className="size-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="border-t border-line" />

                {/* Name & Requested Qty */}
                <div className="grid gap-x-3 gap-y-1.5 sm:grid-cols-[minmax(0,1fr)_120px]">
                  <div>
                    <Field label="Custom item name">
                      <Input
                        value={customDraft.name}
                        onBlur={() => setCustomTouched((prev) => ({ ...prev, name: true }))}
                        onChange={(e) => setCustomDraft({ ...customDraft, name: e.target.value })}
                        placeholder="e.g. Bespoke Monogram Arch"
                      />
                    </Field>
                    <FieldError id="em-custom-name-err" text={showFieldErr("name")} reserveSpace />
                  </div>
                  <div>
                    <Field label="Requested qty">
                      <Input
                        type="number"
                        min={1}
                        step={1}
                        value={customDraft.quantity}
                        onBlur={() => setCustomTouched((prev) => ({ ...prev, quantity: true }))}
                        onChange={(e) =>
                          setCustomDraft({ ...customDraft, quantity: e.target.value })
                        }
                      />
                    </Field>
                    <FieldError id="em-custom-qty-err" text={showFieldErr("quantity")} reserveSpace />
                  </div>
                </div>

                <div className="border-t border-line" />

                {/* Measurements (cm) */}
                <div className="grid gap-x-3 gap-y-1.5 sm:grid-cols-2">
                  <div>
                    <label className="block">
                      <span className="mb-2 flex items-baseline justify-between gap-2 text-[14px] font-semibold text-foreground">
                        <span>Height</span>
                        <span className="text-xs font-normal text-muted-foreground">Optional</span>
                      </span>
                      <div className="relative">
                        <Input
                          type="number"
                          min={0}
                          step="any"
                          value={customDraft.heightCm}
                          onBlur={() => setCustomTouched((prev) => ({ ...prev, heightCm: true }))}
                          onChange={(e) =>
                            setCustomDraft({ ...customDraft, heightCm: e.target.value })
                          }
                          placeholder="0"
                          aria-describedby={
                            showFieldErr("heightCm")
                              ? "em-custom-h-desc em-custom-h-err"
                              : "em-custom-h-desc"
                          }
                          className="pr-11"
                        />
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-y-0 right-3 flex select-none items-center text-xs text-muted-foreground"
                        >
                          cm
                        </span>
                      </div>
                      <span id="em-custom-h-desc" className="sr-only">
                        Height in centimeters (optional)
                      </span>
                    </label>
                    <FieldError id="em-custom-h-err" text={showFieldErr("heightCm")} reserveSpace />
                  </div>
                  <div>
                    <label className="block">
                      <span className="mb-2 flex items-baseline justify-between gap-2 text-[14px] font-semibold text-foreground">
                        <span>Width</span>
                        <span className="text-xs font-normal text-muted-foreground">Optional</span>
                      </span>
                      <div className="relative">
                        <Input
                          type="number"
                          min={0}
                          step="any"
                          value={customDraft.widthCm}
                          onBlur={() => setCustomTouched((prev) => ({ ...prev, widthCm: true }))}
                          onChange={(e) =>
                            setCustomDraft({ ...customDraft, widthCm: e.target.value })
                          }
                          placeholder="0"
                          aria-describedby={
                            showFieldErr("widthCm")
                              ? "em-custom-w-desc em-custom-w-err"
                              : "em-custom-w-desc"
                          }
                          className="pr-11"
                        />
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-y-0 right-3 flex select-none items-center text-xs text-muted-foreground"
                        >
                          cm
                        </span>
                      </div>
                      <span id="em-custom-w-desc" className="sr-only">
                        Width in centimeters (optional)
                      </span>
                    </label>
                    <FieldError id="em-custom-w-err" text={showFieldErr("widthCm")} reserveSpace />
                  </div>
                  <div>
                    <label className="block">
                      <span className="mb-2 flex items-baseline justify-between gap-2 text-[14px] font-semibold text-foreground">
                        <span>Depth</span>
                        <span className="text-xs font-normal text-muted-foreground">Optional</span>
                      </span>
                      <div className="relative">
                        <Input
                          type="number"
                          min={0}
                          step="any"
                          value={customDraft.depthCm}
                          onBlur={() => setCustomTouched((prev) => ({ ...prev, depthCm: true }))}
                          onChange={(e) =>
                            setCustomDraft({ ...customDraft, depthCm: e.target.value })
                          }
                          placeholder="0"
                          aria-describedby={
                            showFieldErr("depthCm")
                              ? "em-custom-d-desc em-custom-d-err"
                              : "em-custom-d-desc"
                          }
                          className="pr-11"
                        />
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-y-0 right-3 flex select-none items-center text-xs text-muted-foreground"
                        >
                          cm
                        </span>
                      </div>
                      <span id="em-custom-d-desc" className="sr-only">
                        Depth in centimeters (optional)
                      </span>
                    </label>
                    <FieldError id="em-custom-d-err" text={showFieldErr("depthCm")} reserveSpace />
                  </div>
                  <div>
                    <Field label="Materials">
                      <Input
                        value={customDraft.materials}
                        onBlur={() => setCustomTouched((prev) => ({ ...prev, materials: true }))}
                        onChange={(e) =>
                          setCustomDraft({ ...customDraft, materials: e.target.value })
                        }
                        placeholder="e.g. Brushed brass, travertine"
                      />
                    </Field>
                    <FieldError id="em-custom-mat-err" text={showFieldErr("materials")} reserveSpace />
                  </div>
                  <div>
                    <Field label="Color">
                      <Input
                        value={customDraft.colors}
                        onBlur={() => setCustomTouched((prev) => ({ ...prev, colors: true }))}
                        onChange={(e) => setCustomDraft({ ...customDraft, colors: e.target.value })}
                        placeholder="e.g. Champagne Gold & Ivory"
                      />
                    </Field>
                    <FieldError id="em-custom-col-err" text={showFieldErr("colors")} reserveSpace />
                  </div>
                  <div>
                    <Field label="Finish">
                      <Input
                        value={customDraft.finish}
                        onBlur={() => setCustomTouched((prev) => ({ ...prev, finish: true }))}
                        onChange={(e) => setCustomDraft({ ...customDraft, finish: e.target.value })}
                        placeholder="e.g. Satin matte lacquer"
                      />
                    </Field>
                    <FieldError id="em-custom-fin-err" text={showFieldErr("finish")} reserveSpace />
                  </div>
                </div>

                <div className="border-t border-line" />

                <div>
                  <Field label="Build instructions">
                    <textarea
                      className={textareaCls}
                      rows={3}
                      value={customDraft.instructions}
                      onBlur={() =>
                        setCustomTouched((prev) => ({ ...prev, instructions: true }))
                      }
                      onChange={(e) =>
                        setCustomDraft({ ...customDraft, instructions: e.target.value })
                      }
                      placeholder="Describe structural requirements, lighting channels, branding placement, and assembly tolerances…"
                    />
                  </Field>
                  <FieldError id="em-custom-inst-err" text={showFieldErr("instructions")} reserveSpace />
                </div>
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-line bg-card px-5 py-3">
                <Button
                  type="button"
                  variant="outline"
                  disabled={customImageUploading}
                  onClick={closeCustomModal}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={customImageUploading || !isCustomDraftValid}
                >
                  {editingCustomId ? "Save changes" : "Save item"}
                </Button>
              </div>
            </form>
          </Modal>

          {customItems.length > 0 ? (
            <ul className="mt-4 divide-y divide-line">
              {customItems.map((ci) => (
                <li key={ci.id} className="py-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <Visual
                        src={ci.referenceImages?.[0] || undefined}
                        label={ci.name}
                        icon={ImagePlus}
                        iconSize={20}
                        className="size-12 shrink-0 rounded-md"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold">{ci.name}</span>
                          <Badge tone="info">
                            {readOnly ? `Approved qty: ${ci.quantity}` : `Qty: ${ci.quantity}`}
                          </Badge>
                          {fabricationStatus.has(ci.id) && fabricationStatus.get(ci.id) !== "Ready to Load" && (
                            <Badge tone="neutral">{fabricationStatus.get(ci.id)}</Badge>
                          )}
                        </div>
                        <div className="mt-1.5 grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
                          <span>
                            <strong className="text-foreground">Dimensions:</strong> {ci.dimensions || "Not specified"}
                          </span>
                          <span>
                            <strong className="text-foreground">Materials:</strong> {ci.materials}
                          </span>
                          <span>
                            <strong className="text-foreground">Colors:</strong> {ci.colors}
                          </span>
                          <span>
                            <strong className="text-foreground">Finish:</strong> {ci.finish}
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          <strong className="text-foreground">Build instructions:</strong>{" "}
                          {ci.instructions}
                        </p>
                      </div>
                    </div>
                    {!readOnly && (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          icon={Pencil}
                          onClick={() => openEditCustomModal(ci)}
                        >
                          Edit
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          icon={X}
                          className={cx(
                            "hover:bg-red-500/10! hover:text-destructive! focus-visible:bg-red-500/10! focus-visible:text-destructive! focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/60 active:bg-red-500/10! active:text-destructive!",
                            pendingRemoval?.kind === "custom" &&
                            pendingRemoval.id === ci.id &&
                            "text-destructive!",
                          )}
                          onClick={() =>
                            setPendingRemoval({ kind: "custom", id: ci.id, name: ci.name })
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-4 text-[13px] text-muted-foreground">
              No custom fabrication items registered for this event yet.
            </p>
          )}
        </section>

        <section className="em-panel em-step-panel">
          <StepHead
            eyebrow="The extras"
            title="Rentals & technical services"
            description="Record rental suppliers, requested quantities, and notes for this event."
          />
          {!readOnly && (
            <>
              <div className="em-pick-row items-end">
                <div className="relative min-w-0 basis-64 flex-1">
                  <SearchableDropdown
                    aria-label="Choose a rental supplier"
                    value={rental}
                    onChange={(value) => { setRental(value); setRentalError("") }}
                    placeholder="Choose a rental supplier."
                    searchPlaceholder="Search company name or supplier type…"
                    emptyMessage="No matching suppliers."
                    options={rentalCatalogOptions(activeCatalogVendors).filter((option) => !isSupplierAdded(brief.rentals, option.value, activeCatalogVendors))}
                    className={cx(fieldCls, "appearance-none pr-9 text-left")}
                  />
                  <ChevronDown size={16} aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                </div>
                <Button type="button" variant="outline" icon={Plus} disabled={!rental || isSupplierAdded(brief.rentals, rental, activeCatalogVendors)} onClick={() => {
                  try {
                    setRentals(addEventSupplier(brief.rentals, rental, activeCatalogVendors))
                    setRental("")
                    setRentalError("")
                  } catch (error) {
                    setRentalError(error instanceof Error ? error.message : "The supplier could not be added.")
                  }
                }}>Add supplier</Button>
              </div>
              <FieldError id="em-rental-error" text={rentalError} />
            </>
          )}
          {brief.rentals.length > 0 ? (
            <ul className="em-rentals">
              {brief.rentals.map((r) => {
                const whRental = warehouseOrder?.rentals.find(
                  (wr) => wr.id === r.id || (r.vendorId && wr.vendorId === r.vendorId),
                )
                const details = rentalDisplay(r)
                const supplierName = details.vendorCompany || details.itemName
                return (
                  <RentalEntry
                    key={r.id}
                    entry={r}
                    savedNote={savedRentals?.find((sr) => sr.id === r.id)?.note}
                    readOnly={readOnly}
                    warehouseRental={whRental}
                    isPendingRemoval={
                      pendingRemoval?.kind === "rental" && pendingRemoval.id === r.id
                    }
                    onChange={(patch) => patchRental(r.id, patch)}
                    onSaveNote={onSaveVendorNote}
                    onRemove={() =>
                      setPendingRemoval({ kind: "rental", id: r.id, name: supplierName })
                    }
                  />
                )
              })}
            </ul>
          ) : (
            <p className="mt-4 text-[13px] text-muted-foreground">
              No rental suppliers discussed yet.
            </p>
          )}
        </section>
      </div>

      <aside className="em-step-aside">
        <div className="em-aside-card em-crew">
          <Users size={20} strokeWidth={1.5} aria-hidden />
          <p className="em-eyebrow mt-5">People behind the moment</p>
          <p className="em-aside-card-title em-aside-card-title--lg">
            A little help bringing it to life.
          </p>
          <p className="em-crew-range tabular-nums">
            {hasGuestCount ? guestStaffing.rangeLabel : "—"}
          </p>
          <p className="em-crew-label">Estimated personnel</p>
          <p className="em-aside-card-meta">
            {hasGuestCount
              ? `For ${pax} guests${day ? ` on ${displayDate(brief.start)}` : ", date to be decided"}.`
              : "Add a guest count to estimate onsite crew."}
          </p>
          <hr className="em-crew-rule" />
          <p className="em-aside-card-meta">
            {sameDay === null
              ? "Add a date to see other approved events that day."
              : sameDay === 0
                ? "No other approved events on this date in your studio."
                : `${sameDay} other approved ${sameDay === 1 ? "event" : "events"} on this date in your studio.`}
          </p>
          <p className="em-aside-card-meta mt-4">
            Planning assumption: 1 person per 15–25 guests, minimum 2. Setup,
            venue and technical needs may change this range. This Site has no
            live crew roster and does not assign staff.
          </p>
        </div>
      </aside>
      <Modal
        open={!!requestPrompt}
        onClose={() => setRequestPrompt(null)}
        title={
          requestPrompt?.review
            ? "Update Replenishment Request"
            : "Request Replenishment"
        }
        compact
      >
        {requestPrompt && (() => {
          const asset = assets.find((a) => a.id === requestPrompt.id)
          const remaining = Math.max(0, requestPrompt.available - requestPrompt.quantity)
          const review = requestPrompt.review
          return (
            <div>
              <div className="rounded-xl border border-line bg-fg/[0.02] px-4 py-3.5">
                <p className="text-sm font-semibold text-foreground">{asset?.name ?? "Selected asset"}</p>
                <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs tabular-nums text-muted-foreground">
                  <span>{requestPrompt.quantity} requested</span>
                  <span aria-hidden>·</span>
                  <span>{requestPrompt.available} available</span>
                  <span aria-hidden>·</span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-amber-400">
                    <span className="size-1.5 rounded-full bg-amber-400" aria-hidden />
                    {requestPrompt.shortage > 0
                      ? `short ${requestPrompt.shortage}`
                      : `${remaining} left (≤ ${stockThreshold(asset?.stock ?? 0)})`}
                  </span>
                </p>
              </div>
              {review ? (
                <div className="mt-3 space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
                  {review.uncoveredShortage > 0 && (
                    <p>
                      Existing request covered {review.snapshot.shortage} short; recalculated shortage is{" "}
                      {review.recalculatedShortage} (+{review.uncoveredShortage} uncovered).
                    </p>
                  )}
                  {review.timingConflict && (
                    <p>
                      Needed-by date moved earlier ({review.oldNeededBy} → {review.newNeededBy}); confirm the existing request can meet the new date.
                    </p>
                  )}
                </div>
              ) : (
                <p className="mt-3 text-xs text-muted-foreground">
                  Creates a linked request for Warehouse Operations. Available stock stays the same.
                </p>
              )}
            </div>
          )
        })()}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => setRequestPrompt(null)}>
            Cancel
          </Button>
          <Button type="button" onClick={() => { if (!requestPrompt) return; setQty(requestPrompt.id, requestPrompt.quantity, true); setRequestPrompt(null) }}>
            {requestPrompt?.review ? "Update request" : "Confirm request"}
          </Button>
        </div>
      </Modal>
      <Modal
        open={!!pendingRemoval}
        onClose={() => setPendingRemoval(null)}
        title={
          pendingRemoval?.kind === "asset"
            ? "Remove stock asset?"
            : pendingRemoval?.kind === "custom"
              ? "Remove custom fabrication item?"
              : "Remove rental supplier?"
        }
        compact
      >
        <p className="text-sm text-muted-foreground">
          {pendingRemoval?.kind === "asset"
            ? `Remove “${pendingRemoval.name}” from this event's asset plan?`
            : pendingRemoval?.kind === "custom"
              ? `Remove “${pendingRemoval.name}” from custom fabrication items?`
              : pendingRemoval
                ? `Remove “${pendingRemoval.name}” from rentals & technical services?`
                : null}
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => setPendingRemoval(null)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="danger"
            onClick={() => {
              if (!pendingRemoval || readOnly) return
              if (pendingRemoval.kind === "asset") {
                const req = brief.requirements.find((item) => item.assetId === pendingRemoval.id)
                if (!req?.boardQuantity) removeReq(pendingRemoval.id)
              } else if (pendingRemoval.kind === "custom") {
                setCustomItems(customItems.filter((item) => item.id !== pendingRemoval.id))
              } else {
                setRentals(brief.rentals.filter((entry) => entry.id !== pendingRemoval.id))
              }
              setPendingRemoval(null)
            }}
          >
            Remove
          </Button>
        </div>
      </Modal>
    </div>
  )
}

export default AssetStep

