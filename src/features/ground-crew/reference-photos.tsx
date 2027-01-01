import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type TouchEvent,
} from "react"
import { createPortal } from "react-dom"
import { ChevronLeft, ChevronRight, Download, Image as ImageIcon, X } from "lucide-react"
import { lockModalScroll } from "./modal-scroll"
import "./reference-viewer.css"

export type ReferencePhoto = { id: string; label: string; src?: string }

export function getCheckpointPhotos(
  record?: { photoUrl?: string; photoUrls?: string[] } | null,
): string[] {
  if (!record) return []
  if (record.photoUrls && record.photoUrls.length > 0) {
    return record.photoUrls.filter((url) => url.trim().length > 0)
  }
  return record.photoUrl && record.photoUrl.trim().length > 0
    ? [record.photoUrl]
    : []
}
export const maxReferencePhotos = 5
const swipeDistance = 40

function ReferenceThumbnail({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false)
  if (!src || failed) return <ImageIcon size={18} aria-hidden="true" />

  return (
    <img
      src={src}
      alt=""
      className="size-full rounded-[7px] object-cover"
      onError={() => setFailed(true)}
    />
  )
}

export function ReferencePhotos({
  assetName,
  photos,
}: {
  assetName: string
  photos: ReferencePhoto[]
}) {
  const [viewIndex, setViewIndex] = useState<number | null>(null)

  return (
    <section
      className="reference-photos"
      aria-label={`${assetName} reference photos`}
    >
      <p className="reference-photos-source">Sent by Events Manager</p>
      <div className="reference-photo-strip">
        {photos.map((photo, index) => (
          <button
            type="button"
            className="reference-thumb"
            key={photo.id}
            aria-label={`Open ${photo.label}`}
            onClick={() => setViewIndex(index)}
          >
            <ReferenceThumbnail key={photo.src} src={photo.src} />
          </button>
        ))}
      </div>
      {viewIndex !== null && (
        <ReferencePhotoViewer
          photos={photos}
          index={viewIndex}
          onIndexChange={setViewIndex}
          onClose={() => setViewIndex(null)}
        />
      )}
    </section>
  )
}

export function ReferencePhotoViewer({
  photos,
  index,
  onIndexChange,
  onClose,
  ariaLabel = "Reference photos",
  getDownloadFilename,
}: {
  photos: ReferencePhoto[]
  index: number
  onIndexChange: (index: number) => void
  onClose: () => void
  ariaLabel?: string
  getDownloadFilename?: (photo: ReferencePhoto, index: number) => string
}) {
  const closeButton = useRef<HTMLButtonElement>(null)
  const touchStartX = useRef<number | null>(null)
  const lastIndex = photos.length - 1
  const photo = photos[index]

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const releaseScroll = lockModalScroll()
    const handleBrowserBack = () => onClose()
    closeButton.current?.focus()
    window.addEventListener("popstate", handleBrowserBack)
    return () => {
      window.removeEventListener("popstate", handleBrowserBack)
      releaseScroll()
      previousFocus?.focus()
    }
  }, [])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose()
      if (event.key === "Tab") {
        const dialog = closeButton.current?.closest('[role="dialog"]')
        const focusable = dialog
          ? Array.from(
              dialog.querySelectorAll<HTMLElement>(
                'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])',
              ),
            )
          : []
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (
          event.shiftKey &&
          (document.activeElement === first ||
            document.activeElement === dialog)
        ) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first?.focus()
        }
      }
      if (event.key === "ArrowLeft" && index > 0) onIndexChange(index - 1)
      if (event.key === "ArrowRight" && index < lastIndex)
        onIndexChange(index + 1)
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [index, lastIndex, onClose, onIndexChange])

  function closeOnBackdrop(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) onClose()
  }

  function handleTouchEnd(event: TouchEvent<HTMLDivElement>) {
    const startX = touchStartX.current
    touchStartX.current = null
    if (startX === null) return
    const distance = event.changedTouches[0].clientX - startX
    if (distance <= -swipeDistance && index < lastIndex)
      onIndexChange(index + 1)
    if (distance >= swipeDistance && index > 0) onIndexChange(index - 1)
  }

  const downloadFilename =
    photo?.src && getDownloadFilename
      ? getDownloadFilename(photo, index)
      : undefined
  const portalTarget = document.getElementById("crew-overlays") ?? document.body

  return createPortal(
    <div
      className="reference-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      onClick={closeOnBackdrop}
      onTouchStart={(event) => {
        touchStartX.current = event.touches[0].clientX
      }}
      onTouchEnd={handleTouchEnd}
    >
      <div className="reference-viewer-top">
        <span className="reference-viewer-count" aria-live="polite">
          {index + 1} of {photos.length}
        </span>
        <div className="reference-viewer-actions">
          {downloadFilename && photo?.src && (
            <a
              href={photo.src}
              download={downloadFilename}
              className="reference-viewer-download"
              aria-label="Download photo"
            >
              <Download size={16} aria-hidden="true" />
              <span>Download</span>
            </a>
          )}
          <button
            ref={closeButton}
            type="button"
            className="reference-viewer-close"
            aria-label="Close photo viewer"
            onClick={onClose}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="reference-viewer-stage" onClick={closeOnBackdrop}>
        {photos.length > 1 && (
          <button
            type="button"
            className="reference-viewer-nav"
            aria-label="Previous photo"
            disabled={index === 0}
            onClick={() => onIndexChange(index - 1)}
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        )}
        <div
          className="reference-viewer-image"
          role="img"
          aria-label={photo.label}
          onClick={closeOnBackdrop}
        >
          {photo.src ? (
            <img src={photo.src} alt={photo.label} />
          ) : (
            <>
              <ImageIcon size={48} aria-hidden="true" />
              <span>{photo.label}</span>
            </>
          )}
        </div>
        {photos.length > 1 && (
          <button
            type="button"
            className="reference-viewer-nav"
            aria-label="Next photo"
            disabled={index === lastIndex}
            onClick={() => onIndexChange(index + 1)}
          >
            <ChevronRight size={22} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>,
    portalTarget,
  )
}
