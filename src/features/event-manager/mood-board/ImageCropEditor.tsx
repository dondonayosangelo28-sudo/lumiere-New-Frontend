import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react"
import { ChevronLeft, ChevronRight, Image, Maximize, X } from "lucide-react"
import { Button, cx } from "../../../components/ui/ui"
import { safeImage, type Pin } from "../model"
import {
  adjustCrop,
  cropImageTransform,
  cropOffset,
  rotateOffset,
  type CropHandle,
  type CropRatio,
  type PinCrop,
} from "./image-crop"

function RatioShapeIcon({ width, height }: { width: number; height: number }) {
  const x = (18 - width) / 2
  const y = (18 - height) / 2
  return (
    <svg width="24" height="24" viewBox="0 0 18 18" fill="none" aria-hidden>
      <rect
        x={x}
        y={y}
        width={width}
        height={height}
        rx="2"
        stroke="currentColor"
        strokeWidth="1.6"
      />
    </svg>
  )
}

const ratios: readonly {
  value: CropRatio
  label: string
  renderIcon: () => ReactNode
}[] = [
  { value: "free", label: "Freeform", renderIcon: () => <Maximize size={20} aria-hidden /> },
  { value: "original", label: "Original", renderIcon: () => <Image size={20} aria-hidden /> },
  { value: "square", label: "1:1", renderIcon: () => <RatioShapeIcon width={12} height={12} /> },
  { value: "4:5", label: "4:5", renderIcon: () => <RatioShapeIcon width={11.2} height={14} /> },
  { value: "4:3", label: "4:3", renderIcon: () => <RatioShapeIcon width={14} height={10.5} /> },
  { value: "3:4", label: "3:4", renderIcon: () => <RatioShapeIcon width={10.5} height={14} /> },
  { value: "16:9", label: "16:9", renderIcon: () => <RatioShapeIcon width={15} height={8.5} /> },
  { value: "9:16", label: "9:16", renderIcon: () => <RatioShapeIcon width={8.5} height={15} /> },
]
const ratiosPerPage = 3
const lastRatioPage = Math.ceil(ratios.length / ratiosPerPage) - 1

export function ImageCropControls({ draft, ratio, onRatio, onChange, onCancel, onDone }: {
  draft: PinCrop
  ratio: CropRatio
  onRatio: (value: CropRatio) => void
  onChange: (value: PinCrop) => void
  onCancel: () => void
  onDone: () => void
}) {
  const angle = draft.angle ?? 0
  const [editingAngle, setEditingAngle] = useState(false)
  const [angleInput, setAngleInput] = useState(String(angle))
  const [ratioPage, setRatioPage] = useState(() =>
    Math.floor(Math.max(0, ratios.findIndex((option) => option.value === ratio)) / ratiosPerPage),
  )
  const firstRatio = Math.min(ratioPage * ratiosPerPage, ratios.length - ratiosPerPage)
  const visibleRatios = ratios.slice(firstRatio, firstRatio + ratiosPerPage)

  useEffect(() => {
    if (!editingAngle) setAngleInput(String(angle))
  }, [angle, editingAngle])

  const commitAngle = (raw: string) => {
    const cleaned = raw.replace(/°/g, "").trim()
    const parsed = Number(cleaned)
    if (!cleaned || !Number.isFinite(parsed)) {
      setAngleInput(String(angle))
      setEditingAngle(false)
      return
    }
    const clamped = Math.max(-180, Math.min(180, Math.round(parsed)))
    onChange({ ...draft, angle: clamped })
    setAngleInput(String(clamped))
    setEditingAngle(false)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-panel-scroll h-auto! min-h-0 flex-1 space-y-6">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground">Crop image</h3>
          <button type="button" autoFocus onClick={onCancel} aria-label="Close crop" className="rounded-md p-1.5 text-muted-foreground hover:bg-elev hover:text-foreground">
            <X size={16} aria-hidden />
          </button>
        </div>
        <div role="group" aria-label="Aspect ratio" className="space-y-2">
          <p className="text-xs font-medium text-foreground">Aspect ratio</p>
          <div className="relative px-6">
            <button
              type="button"
              aria-label="Previous aspect ratios"
              disabled={ratioPage === 0}
              onClick={() => setRatioPage(ratioPage - 1)}
              className="absolute bottom-5 left-0 top-0 grid w-5 place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-30"
            >
              <ChevronLeft size={16} aria-hidden />
            </button>
            <div className="grid grid-cols-3 gap-2.5">
              {visibleRatios.map(({ value, label, renderIcon }) => {
                const selected = ratio === value
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onRatio(value)}
                    className="group flex min-w-0 flex-col gap-1.5 rounded-lg text-xs leading-tight text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <span className={cx(
                      "grid aspect-square w-full place-items-center rounded-lg border transition-colors",
                      selected ? "border-fg/55 bg-fg/[0.07] ring-1 ring-inset ring-fg/20" : "border-line bg-panel group-hover:border-fg/25 group-hover:bg-elev",
                    )}>
                      {renderIcon()}
                    </span>
                    <span className={cx("w-full break-words text-center", selected ? "font-semibold" : "text-muted-foreground")}>{label}</span>
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              aria-label="Next aspect ratios"
              disabled={ratioPage === lastRatioPage}
              onClick={() => setRatioPage(ratioPage + 1)}
              className="absolute bottom-5 right-0 top-0 grid w-5 place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-30"
            >
              <ChevronRight size={16} aria-hidden />
            </button>
          </div>
        </div>
        <div className="space-y-3">
          <span className="block text-xs font-medium text-foreground">Rotate</span>
          {(() => {
            const angle = draft.angle ?? 0
            const pct = ((angle + 180) / 360) * 100
            const fillLeft = Math.min(50, pct)
            const fillWidth = Math.abs(pct - 50)
            return (
              <div className="flex items-center gap-2.5">
                <div className="relative flex h-9 min-w-0 flex-1 items-center px-2.5">
                  <div className="relative h-1.5 w-full rounded-full bg-fg/15">
                    <span
                      aria-hidden
                      className="pointer-events-none absolute -top-3 left-1/2 size-1 -translate-x-1/2 rounded-full bg-muted-foreground/55"
                    />
                    <span
                      aria-hidden
                      className="pointer-events-none absolute left-1 top-1/2 size-1 -translate-y-1/2 rounded-full bg-muted-foreground/55"
                    />
                    <span
                      aria-hidden
                      className="pointer-events-none absolute right-1 top-1/2 size-1 -translate-y-1/2 rounded-full bg-muted-foreground/55"
                    />
                    <span
                      aria-hidden
                      className="pointer-events-none absolute inset-y-0 rounded-full bg-fg"
                      style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }}
                    />
                    <span
                      aria-hidden
                      className="pointer-events-none absolute top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-fg bg-card shadow-sm"
                      style={{ left: `${pct}%` }}
                    />
                  </div>
                  <input
                    type="range"
                    min={-180}
                    max={180}
                    value={angle}
                    aria-label="Rotate"
                    onDoubleClick={() => onChange({ ...draft, angle: 0 })}
                    onChange={(event) =>
                      onChange({ ...draft, angle: Number(event.currentTarget.value) })
                    }
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="Rotate angle degrees"
                  value={editingAngle ? angleInput : `${angle}°`}
                  onFocus={(e) => {
                    const input = e.currentTarget
                    setEditingAngle(true)
                    setAngleInput(String(angle))
                    requestAnimationFrame(() => input.select())
                  }}
                  onChange={(e) => {
                    const next = e.currentTarget.value
                    setAngleInput(next)
                    const cleaned = next.replace(/°/g, "").trim()
                    if (/^-?\d+$/.test(cleaned)) {
                      const parsed = Number(cleaned)
                      if (parsed >= -180 && parsed <= 180) {
                        onChange({ ...draft, angle: parsed })
                      }
                    }
                  }}
                  onBlur={() => commitAngle(angleInput)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      commitAngle(angleInput)
                      e.currentTarget.blur()
                    } else if (e.key === "Escape") {
                      e.preventDefault()
                      setAngleInput(String(angle))
                      setEditingAngle(false)
                      e.currentTarget.blur()
                    }
                  }}
                  className="h-9 w-14 shrink-0 rounded-xl border border-line bg-panel px-1.5 text-center text-xs font-medium tabular-nums text-foreground outline-none transition-colors focus:border-fg/40 focus:ring-2 focus:ring-fg/15"
                />
              </div>
            )
          })()}
        </div>
      </div>
      <div className="flex shrink-0 justify-end gap-2.5 border-t border-line bg-panel px-3.5 py-3">
        <Button type="button" variant="outline" className="min-w-[72px] rounded-lg!" onClick={onCancel}>Cancel</Button>
        <Button type="button" variant="solid" className="min-w-[72px] rounded-lg!" onClick={onDone}>Done</Button>
      </div>
    </div>
  )
}

const handles = [
  { name: "nw", label: "Top left", position: "left-0 top-0 cursor-nwse-resize", turn: "" },
  { name: "ne", label: "Top right", position: "left-full top-0 cursor-nesw-resize", turn: "rotate-90" },
  { name: "sw", label: "Bottom left", position: "left-0 top-full cursor-nesw-resize", turn: "-rotate-90" },
  { name: "se", label: "Bottom right", position: "left-full top-full cursor-nwse-resize", turn: "rotate-180" },
] as const

export default function ImageCropEditor({ pin, draft, box, pageHeight, ratio, filter, onChange, onPan, onImageSize }: {
  pin: Pin
  draft: PinCrop
  box: { width: number; height: number; centerX: number; centerY: number }
  pageHeight: number
  ratio: number | null
  filter?: string
  onChange: (value: PinCrop) => void
  onPan: (value: PinCrop, centerX: number, centerY: number) => void
  onImageSize: (aspect: number) => void
}) {
  const stage = useRef<HTMLDivElement>(null)
  const [showCropGrid, setShowCropGrid] = useState(false)
  const drag = useRef<{
    handle: "move" | CropHandle
    x: number
    y: number
    origin: PinCrop
    centerX: number
    centerY: number
  } | null>(null)
  const move = (event: PointerEvent) => {
    if (!drag.current || !stage.current) return
    const { handle, x, y, origin, centerX, centerY } = drag.current
    const { offsetWidth, offsetHeight } = stage.current
    const angle = pin.rotation * Math.PI / 180
    const rotatedWidth = Math.abs(Math.cos(angle)) * offsetWidth + Math.abs(Math.sin(angle)) * offsetHeight
    const scale = stage.current.getBoundingClientRect().width / rotatedWidth
    if (!Number.isFinite(scale) || !scale || !offsetHeight || !offsetWidth) return
    const [dx, dy] = rotateOffset(event.clientX - x, event.clientY - y, -pin.rotation)
    const px = dx / (offsetWidth * scale) * (pin.flipX ? -100 : 100)
    const py = dy / (offsetHeight * scale) * (pin.flipY ? -100 : 100)
    if (handle === "move") {
      if (dx || dy) setShowCropGrid(true)
      const draft = adjustCrop(origin, handle, -px, -py, ratio)
      const [oldX, oldY] = cropOffset(pin, origin, box.width, box.height)
      const [newX, newY] = cropOffset(pin, draft, box.width, box.height)
      onPan(draft, centerX + oldX - newX, centerY + oldY - newY)
      return
    }
    onChange(adjustCrop(origin, handle, px, py, ratio))
  }
  const start = (event: PointerEvent<HTMLElement>, handle: "move" | CropHandle) => {
    if (event.button !== 0) return
    event.stopPropagation()
    drag.current = { handle, x: event.clientX, y: event.clientY, origin: draft, centerX: box.centerX, centerY: box.centerY }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const stop = () => {
    drag.current = null
    setShowCropGrid(false)
  }
  const cropStyle = { left: `${draft.x}%`, top: `${draft.y}%`, width: `${draft.width}%`, height: `${draft.height}%` }

  if (!pin.image || !safeImage(pin.image)) return null

  return (
    <div
      ref={stage}
      role="group"
      aria-label="On-canvas crop"
      className="absolute z-20 touch-none select-none"
      style={{
        left: `${(box.centerX - box.width / 2) / 8}%`,
        top: `${(box.centerY - box.height / 2) / pageHeight * 100}%`,
        width: `${box.width / 8}%`,
        height: `${box.height / pageHeight * 100}%`,
        transform: `rotate(${pin.rotation}deg) scale(${pin.flipX ? -1 : 1}, ${pin.flipY ? -1 : 1})`,
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerMove={move}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    >
      <div className="pointer-events-none absolute inset-0 overflow-hidden ring-1 ring-white/60">
        <img src={pin.image} alt={pin.title} draggable={false} referrerPolicy="no-referrer"
          onLoad={({ currentTarget }) => {
            if (currentTarget.naturalHeight) onImageSize(currentTarget.naturalWidth / currentTarget.naturalHeight)
          }}
          className="block size-full object-fill"
          style={{ filter, transform: draft.angle ? cropImageTransform(draft.angle, box.width / box.height) : undefined }} />
        <div className="absolute shadow-[0_0_0_9999px_rgb(0_0_0/0.55)]" style={cropStyle} />
      </div>
      <div className="absolute cursor-move border border-white shadow-[0_0_0_1px_rgb(0_0_0/0.55)]"
        style={cropStyle} onPointerDown={(event) => start(event, "move")}>
        {showCropGrid && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 drop-shadow-[0_0_1px_rgba(0,0,0,0.65)]">
            <span className="absolute inset-y-0 left-1/3 w-px bg-white/65" />
            <span className="absolute inset-y-0 left-2/3 w-px bg-white/65" />
            <span className="absolute inset-x-0 top-1/3 h-px bg-white/65" />
            <span className="absolute inset-x-0 top-2/3 h-px bg-white/65" />
          </div>
        )}
        {handles.map(({ name, label, position, turn }) => (
          <button key={name} type="button" aria-label={`${label} crop handle`}
            className={cx("absolute z-10 grid size-4 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring", position)}
            onPointerDown={(event) => start(event, name)}
            onKeyDown={(event) => {
              const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
              const delta = directions[event.key]
              if (!delta) return
              event.preventDefault()
              event.stopPropagation()
              const step = event.shiftKey ? 5 : 1
              onChange(adjustCrop(draft, name, delta[0] * step, delta[1] * step, ratio))
            }}>
            <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={cx("pointer-events-none size-4", turn)}>
              <path d="M7 13V7h6" stroke="black" strokeOpacity={0.5} strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" />
              <path d="M7 13V7h6" stroke="white" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ))}
      </div>
    </div>
  )
}
