import { useId, useState } from "react"
import { FilePenLine, X } from "lucide-react"
import { Badge, Button, cx } from "../../../components/ui/ui"
import type { EventRentalRecord } from "../../../operations/types"
import { rentalDisplay } from "./event-rentals"
import type { Rental } from "../model"
import { textareaCls } from "../shared"

export default function RentalEntry({
  entry,
  savedNote = "",
  readOnly,
  warehouseRental,
  isPendingRemoval = false,
  onChange,
  onSaveNote,
  onRemove,
}: {
  entry: Rental
  savedNote?: string
  readOnly: boolean
  warehouseRental?: EventRentalRecord
  isPendingRemoval?: boolean
  onChange: (patch: Partial<Rental>) => void
  onSaveNote?: () => Promise<boolean>
  onRemove: () => void
}) {
  const [noteOpen, setNoteOpen] = useState(false)
  const [savingNote, setSavingNote] = useState(false)
  const [saveError, setSaveError] = useState("")
  const noteId = useId()
  const details = rentalDisplay(entry)
  const company = details.vendorCompany || details.itemName
  const confirmationStatus =
    warehouseRental?.confirmationStatus ?? entry.confirmationStatus ?? "Pending Confirmation"
  const bookingReference = warehouseRental?.bookingReference || entry.bookingReference
  const contact = entry.contact?.trim()
  const hasUnsavedNote = (entry.note ?? "") !== savedNote

  const handleSaveNote = async () => {
    if (!onSaveNote || savingNote || !hasUnsavedNote) return
    setSavingNote(true)
    setSaveError("")
    try {
      const ok = await onSaveNote()
      if (!ok) setSaveError("Could not save note. Please try again.")
    } catch {
      setSaveError("Could not save note. Please try again.")
    } finally {
      setSavingNote(false)
    }
  }

  return (
    <li className="border-b border-line py-4 last:border-b-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-words text-sm font-medium">{company}</span>
            {confirmationStatus === "Confirmed" && (
              <Badge tone="success">{confirmationStatus}</Badge>
            )}
          </div>
          <div className="mt-1 break-words text-xs text-muted-foreground">
            {details.supplierType || "Supplier type not recorded"}
            {contact ? ` · ${contact}` : ""}
            {bookingReference ? ` · Booking ref: ${bookingReference}` : ""}
          </div>
        </div>
        {!readOnly && (
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              icon={FilePenLine}
              aria-expanded={noteOpen}
              aria-controls={noteId}
              onClick={() => setNoteOpen((value) => !value)}
            >
              {noteOpen ? "Hide note" : entry.note ? "Edit note" : "Add note"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              icon={X}
              className={cx(
                "active:text-destructive!",
                isPendingRemoval && "text-destructive!",
              )}
              aria-label={`Remove ${company}`}
              onClick={onRemove}
            >
              Remove
            </Button>
          </div>
        )}
      </div>
      {readOnly ? (
        !!entry.note?.trim() && (
          <p className="mt-3 whitespace-pre-wrap break-words rounded-lg border border-line bg-[var(--em-inset)] px-3 py-2 text-xs leading-relaxed text-foreground">
            {entry.note}
          </p>
        )
      ) : (
        noteOpen && (
          <div id={noteId} className="mt-3">
            <textarea
              aria-label={`Internal note for ${company}`}
              className={textareaCls}
              rows={3}
              value={entry.note ?? ""}
              placeholder="Discussion notes, delivery arrangements, or instructions…"
              onChange={(event) => {
                setSaveError("")
                onChange({ note: event.target.value })
              }}
            />
            {saveError && (
              <p role="alert" className="mt-1.5 text-xs font-medium text-danger">
                {saveError}
              </p>
            )}
            <div className="mt-2 flex items-center justify-between gap-3">
              <div>
                {!!entry.note && (
                  <button
                    type="button"
                    disabled={savingNote}
                    onClick={() => {
                      setSaveError("")
                      onChange({ note: "" })
                    }}
                    className="cursor-pointer rounded-sm text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50"
                  >
                    Clear note
                  </button>
                )}
              </div>
              {onSaveNote && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingNote || !hasUnsavedNote}
                  onClick={handleSaveNote}
                >
                  {savingNote ? "Saving…" : "Save note"}
                </Button>
              )}
            </div>
          </div>
        )
      )}
    </li>
  )
}
