import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { ArrowRight, Flag, Minus, Plus, X } from "lucide-react"
import { lockModalScroll } from "./modal-scroll"
import { ProofUpload } from "./proof-upload"

export type CrewReport = {
  id: number
  item: string
  quantity: string
  note: string
  type: "Damaged" | "Missing"
  photo: string
  status: "Waiting for checking" | "Validated" | "Rejected"
  managerNote?: string
  stage: "arrival" | "pullout"
}
type ReportItem = { name: string; quantity: number }
type ReportForm = {
  item: string
  quantity: number
  note: string
  type: "Damaged" | "Missing"
}

export function ReportedItems({
  stage,
  item,
  reports,
  setReports,
  disabled,
  trucks = [],
  defaultTruckId = "",
}: {
  stage: "arrival" | "pullout"
  item: ReportItem
  reports: CrewReport[]
  setReports: (
    reports: CrewReport[],
    photos: File[],
    batchId?: string,
  ) => Promise<boolean>
  disabled: boolean
  trucks?: { id: string; label: string }[]
  defaultTruckId?: string
}) {
  const emptyForm = (): ReportForm => ({
    item: item.name,
    quantity: 1,
    note: "",
    type: "Missing",
  })
  const [form, setForm] = useState<ReportForm>(emptyForm)
  const [photos, setPhotos] = useState<File[]>([])
  const [selectedTruckId, setSelectedTruckId] = useState(
    defaultTruckId || trucks[0]?.id || "",
  )
  const [confirmTruck, setConfirmTruck] = useState(false)
  const [open, setOpen] = useState(false)
  const [closingSheet, setClosingSheet] = useState(false)
  const closeTimer = useRef<number | undefined>(undefined)
  const sheetRef = useRef<HTMLDivElement>(null)
  const sheetDragStart = useRef<{ y: number; time: number } | null>(null)
  const [sheetDragOffset, setSheetDragOffset] = useState(0)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const submitLock = useRef(false)
  const valid =
    Number.isInteger(form.quantity) &&
    form.quantity >= 1 &&
    form.quantity <= item.quantity &&
    (form.type !== "Damaged" || photos.length > 0)

  useEffect(() => {
    if (!open) return
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const releaseScroll = lockModalScroll()
    sheetRef.current?.focus()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close()
      if (event.key !== "Tab" || !sheetRef.current) return
      const focusable = Array.from(
        sheetRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      )
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === sheetRef.current)
      ) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
    const handleBrowserBack = () => close()
    document.addEventListener("keydown", handleKeyDown)
    window.addEventListener("popstate", handleBrowserBack)
    return () => {
      document.removeEventListener("keydown", handleKeyDown)
      window.removeEventListener("popstate", handleBrowserBack)
      releaseScroll()
      previousFocus?.focus()
    }
  }, [open])

  function close() {
    setClosingSheet(true)
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(
      () => {
        setOpen(false)
        setClosingSheet(false)
        triggerRef.current?.focus()
      },
      document.documentElement.hasAttribute("data-reduce-motion") ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? 120
        : 280,
    )
    setSheetDragOffset(0)
    sheetDragStart.current = null
  }
  const sheetDragProps = {
    onPointerDown: (event: React.PointerEvent<HTMLSpanElement>) => {
      sheetDragStart.current = { y: event.clientY, time: performance.now() }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove: (event: React.PointerEvent<HTMLSpanElement>) => {
      if (sheetDragStart.current)
        setSheetDragOffset(
          Math.max(0, event.clientY - sheetDragStart.current.y),
        )
    },
    onPointerUp: (event: React.PointerEvent<HTMLSpanElement>) => {
      if (!sheetDragStart.current) return
      const distance = Math.max(0, event.clientY - sheetDragStart.current.y)
      const velocity =
        distance / Math.max(1, performance.now() - sheetDragStart.current.time)
      sheetDragStart.current = null
      setSheetDragOffset(0)
      if (distance > 120 || velocity > 0.65) close()
    },
    onPointerCancel: () => {
      sheetDragStart.current = null
      setSheetDragOffset(0)
    },
  }

  function startReport() {
    setForm(emptyForm())
    setPhotos([])
    setSelectedTruckId(defaultTruckId || trucks[0]?.id || "")
    setConfirmTruck(false)
    submitLock.current = false
    setClosingSheet(false)
    setOpen(true)
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!valid || submitLock.current) return
    submitLock.current = true
    const data = {
      ...form,
      quantity: String(form.quantity),
      note: form.note.trim(),
      photo:
        form.type === "Damaged"
          ? photos.map((file) => file.name).join(", ")
          : "",
    }
    const nextId = Math.max(0, ...reports.map((report) => report.id)) + 1
    const confirmedBatchId =
      stage === "arrival" &&
      form.type === "Damaged" &&
      confirmTruck &&
      selectedTruckId
        ? selectedTruckId
        : undefined
    if (
      !(await setReports(
        [
          ...reports,
          { ...data, id: nextId, stage, status: "Waiting for checking" },
        ],
        form.type === "Damaged" ? photos : [],
        confirmedBatchId,
      ))
    ) {
      submitLock.current = false
      return
    }
    close()
  }

  return (
    <div className="asset-report-control">
      <button
        ref={triggerRef}
        type="button"
        className="report-issue-button"
        aria-label={`Report an issue for ${item.name}`}
        disabled={disabled}
        onClick={startReport}
      >
        <Flag size={17} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            className={`leave-sheet-backdrop${
              closingSheet ? " is-closing" : ""
            }`}
            onClick={close}
          >
            <div
              className={`leave-sheet${
                sheetDragOffset !== 0 ? " is-dragging" : ""
              }${closingSheet ? " is-closing" : ""}`}
              role="dialog"
              aria-modal="true"
              aria-labelledby="report-sheet-title"
              ref={sheetRef}
              tabIndex={-1}
              onClick={(event) => event.stopPropagation()}
              style={{ transform: `translateY(${sheetDragOffset}px)` }}
            >
              <span
                className="leave-sheet-handle"
                aria-hidden="true"
                {...sheetDragProps}
                style={{ touchAction: "none" }}
              />
              <header className="leave-sheet-head">
                <div>
                  <div className="eyebrow">REPORT</div>
                  <h2 id="report-sheet-title">Report an item</h2>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Close report form"
                  onClick={close}
                >
                  <X size={16} />
                </button>
              </header>
              <form className="report-sheet-form" onSubmit={submit}>
                <div className="leave-sheet-body report-sheet-body">
                  <div>
                    <span className="field-label">Item</span>
                    <p className="report-item-name">{item.name}</p>
                  </div>
                  <fieldset className="report-type-field">
                    <legend className="field-label">Type</legend>
                    <div className="report-type-options">
                      {(["Missing", "Damaged"] as const).map((type) => (
                        <label
                          className={`report-type-option ${
                            form.type === type ? "selected" : ""
                          }`}
                          key={type}
                        >
                          <input
                            type="radio"
                            name={`report-type-${stage}-${item.name}`}
                            value={type}
                            checked={form.type === type}
                            onChange={() => setForm({ ...form, type })}
                          />
                          <span>{type}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <div>
                    <label
                      className="field-label"
                      htmlFor={`report-quantity-${stage}-${item.name}`}
                    >
                      Quantity
                    </label>
                    <div className="report-stepper">
                      <button
                        type="button"
                        aria-label="Decrease quantity"
                        disabled={form.quantity <= 1}
                        onClick={() =>
                          setForm({ ...form, quantity: form.quantity - 1 })
                        }
                      >
                        <Minus size={16} />
                      </button>
                      <input
                        id={`report-quantity-${stage}-${item.name}`}
                        type="number"
                        min="1"
                        max={item.quantity}
                        step="1"
                        value={form.quantity}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            quantity: Number(event.target.value),
                          })
                        }
                      />
                      <button
                        type="button"
                        aria-label="Increase quantity"
                        disabled={form.quantity >= item.quantity}
                        onClick={() =>
                          setForm({ ...form, quantity: form.quantity + 1 })
                        }
                      >
                        <Plus size={16} />
                      </button>
                    </div>
                  </div>
                  <div>
                    <label
                      className="field-label report-note-label"
                      htmlFor={`report-note-${stage}-${item.name}`}
                    >
                      Note <span>Optional</span>
                    </label>
                    <textarea
                      id={`report-note-${stage}-${item.name}`}
                      placeholder="Add a note for the warehouse manager"
                      value={form.note}
                      onChange={(event) =>
                        setForm({ ...form, note: event.target.value })
                      }
                    />
                  </div>
                  {stage === "arrival" &&
                    form.type === "Damaged" &&
                    trucks.length > 0 && (
                      <div>
                        <label
                          className="field-label"
                          htmlFor={`report-truck-${stage}-${item.name}`}
                        >
                          Truck
                        </label>
                        <select
                          id={`report-truck-${stage}-${item.name}`}
                          value={selectedTruckId}
                          onChange={(event) =>
                            setSelectedTruckId(event.target.value)
                          }
                          className="h-10 w-full rounded-lg border border-line bg-card px-2.5 text-sm text-foreground"
                        >
                          {trucks.map((truck) => (
                            <option key={truck.id} value={truck.id}>
                              {truck.label}
                            </option>
                          ))}
                        </select>
                        <label className="mt-2.5 flex items-start gap-2 text-xs text-foreground/90">
                          <input
                            type="checkbox"
                            checked={confirmTruck}
                            onChange={(event) =>
                              setConfirmTruck(event.target.checked)
                            }
                            className="mt-0.5 size-4 shrink-0 rounded border-line accent-primary"
                          />
                          <span>
                            Confirm this truck carried the affected item
                          </span>
                        </label>
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          Not sure? Leave unchecked to submit without a truck
                          for Warehouse follow-up.
                        </p>
                      </div>
                    )}
                  {form.type === "Damaged" && (
                    <ProofUpload
                      id={`report-photo-${stage}-${item.name}`}
                      title="Photo"
                      optionalLabel="Required"
                      files={photos}
                      onChange={setPhotos}
                      maxFiles={3}
                      compact
                      dynamicCounter
                      className="compact-proof-upload"
                      hint=""
                    />
                  )}
                </div>
                <footer className="leave-sheet-footer">
                  <button
                    type="button"
                    className="leave-close-button"
                    onClick={close}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="primary-button"
                    disabled={!valid}
                  >
                    Submit report <ArrowRight size={15} />
                  </button>
                </footer>
              </form>
            </div>
          </div>,
          document.getElementById("crew-overlays")!,
        )}
    </div>
  )
}
