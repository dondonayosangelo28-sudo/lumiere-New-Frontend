import { useLayoutEffect, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, Download, Maximize, X, ZoomIn } from "lucide-react"
import Modal from "./Modal"

export default function FullscreenPhotoViewer({ photos, index, label, downloadPrefix, onIndexChange, onClose }: {
  photos: string[]
  index: number
  label: string
  downloadPrefix: string
  onIndexChange: (index: number) => void
  onClose: () => void
}) {
  const [zoomed, setZoomed] = useState(false)
  const viewportRef = useRef<HTMLDivElement>(null)
  const dragStart = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const title = `${label} ${index + 1}`
  const photo = photos[index]
  const controls = "grid size-11 shrink-0 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    viewport.scrollLeft = zoomed ? (viewport.scrollWidth - viewport.clientWidth) / 2 : 0
    viewport.scrollTop = zoomed ? (viewport.scrollHeight - viewport.clientHeight) / 2 : 0
  }, [index, zoomed])

  const showPhoto = (nextIndex: number) => {
    setZoomed(false)
    onIndexChange(nextIndex)
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      hideHeader
      panelClassName="fixed! inset-0 h-dvh max-h-none! max-w-none! overflow-hidden! rounded-none! border-0! bg-transparent! p-0! shadow-none!"
    >
      <div className="relative flex h-full min-h-0 flex-col">
        <div className="flex items-center justify-between gap-3 px-3 pt-3 sm:px-5">
          <h2 className="min-w-0 truncate text-sm font-semibold text-white">{title}</h2>
          <div className="flex shrink-0 gap-1.5">
            <a href={photo} download={`${downloadPrefix}-${index + 1}`} aria-label="Download photo" title="Download photo" className={controls}>
              <Download size={19} aria-hidden="true" />
            </a>
            <button
              type="button"
              aria-label={zoomed ? "Fit to screen" : "Zoom in"}
              title={zoomed ? "Fit to screen" : "Zoom in"}
              className={controls}
              onClick={() => setZoomed((current) => !current)}
            >
              {zoomed ? <Maximize size={19} aria-hidden="true" /> : <ZoomIn size={19} aria-hidden="true" />}
            </button>
            <button type="button" aria-label="Close preview" title="Close preview" className={controls} onClick={onClose}>
              <X size={20} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="relative min-h-0 flex-1 px-2 pt-2 pb-3 sm:px-14">
          <div
            ref={viewportRef}
            className={`h-full w-full ${zoomed ? "cursor-grab overflow-auto active:cursor-grabbing" : "overflow-hidden"}`}
            onPointerDown={(event) => {
              if (!zoomed || event.pointerType !== "mouse" || event.button !== 0) return
              const viewport = event.currentTarget
              dragStart.current = { x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop }
              viewport.setPointerCapture(event.pointerId)
            }}
            onPointerMove={(event) => {
              const start = dragStart.current
              if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return
              event.currentTarget.scrollLeft = start.left + start.x - event.clientX
              event.currentTarget.scrollTop = start.top + start.y - event.clientY
            }}
            onLostPointerCapture={() => { dragStart.current = null }}
          >
            <div className={zoomed ? "h-[200%] w-[200%]" : "size-full"}>
              <img src={photo} alt={title} draggable={false} className="block size-full select-none object-contain" />
            </div>
          </div>
          {photos.length > 1 && (
            <>
              <button type="button" aria-label="Previous photo" disabled={index === 0} className={`${controls} absolute top-1/2 left-2 -translate-y-1/2 disabled:opacity-30`} onClick={() => showPhoto(index - 1)}>
                <ChevronLeft size={22} aria-hidden="true" />
              </button>
              <button type="button" aria-label="Next photo" disabled={index === photos.length - 1} className={`${controls} absolute top-1/2 right-2 -translate-y-1/2 disabled:opacity-30`} onClick={() => showPhoto(index + 1)}>
                <ChevronRight size={22} aria-hidden="true" />
              </button>
              <span className="sr-only" aria-live="polite">{index + 1} of {photos.length}</span>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
