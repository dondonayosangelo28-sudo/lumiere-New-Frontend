import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { Popover } from "@base-ui/react/popover"
import { useCloseOnOverlay, useOverlayContainer } from "../../../components/overlay/OverlayLayer"
import { cx } from "../../../components/ui/ui"

type Hsv = { h: number; s: number; v: number }

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

function normalizeHex(hex: string): string {
  const clean = hex.trim().replace(/^#/, "")
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return (
      "#" +
      clean
        .split("")
        .map((c) => c + c)
        .join("")
        .toLowerCase()
    )
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return `#${clean.toLowerCase()}`
  }
  return "#292524"
}

export function hexToHsv(hex: string): Hsv {
  const norm = normalizeHex(hex).slice(1)
  const r = Number.parseInt(norm.slice(0, 2), 16) / 255
  const g = Number.parseInt(norm.slice(2, 4), 16) / 255
  const b = Number.parseInt(norm.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h = Math.round(h * 60)
    if (h < 0) h += 360
  }
  const s = max === 0 ? 0 : Math.round((d / max) * 100)
  const v = Math.round(max * 100)
  return { h, s, v }
}

export function hsvToHex(h: number, s: number, v: number): string {
  const hh = ((h % 360) + 360) % 360
  const ss = clamp(s, 0, 100) / 100
  const vv = clamp(v, 0, 100) / 100
  const c = vv * ss
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1))
  const m = vv - c
  let r1 = 0
  let g1 = 0
  let b1 = 0
  if (hh < 60) [r1, g1, b1] = [c, x, 0]
  else if (hh < 120) [r1, g1, b1] = [x, c, 0]
  else if (hh < 180) [r1, g1, b1] = [0, c, x]
  else if (hh < 240) [r1, g1, b1] = [0, x, c]
  else if (hh < 300) [r1, g1, b1] = [x, 0, c]
  else [r1, g1, b1] = [c, 0, x]
  const toHex = (n: number) =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, "0")
  return `#${toHex(r1)}${toHex(g1)}${toHex(b1)}`
}

export default function PenColorWheelPicker({
  color,
  onChange,
  isCustomActive,
}: {
  color: string
  onChange: (hex: string) => void
  isCustomActive: boolean
}) {
  const [open, setOpen] = useState(false)
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(color))
  const wheelRef = useRef<HTMLDivElement>(null)
  const container = useOverlayContainer()
  useCloseOnOverlay(() => setOpen(false))

  useEffect(() => {
    if (!open) return
    setHsv(hexToHsv(color))
  }, [open, color])

  const commitHsv = (next: Hsv) => {
    setHsv(next)
    onChange(hsvToHex(next.h, next.s, next.v))
  }

  const updateHueFromPointer = (clientX: number, clientY: number) => {
    const el = wheelRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const dx = clientX - cx
    const dy = clientY - cy
    const deg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360
    commitHsv({ ...hsv, h: Math.round(deg) })
  }

  const handleWheelPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    updateHueFromPointer(e.clientX, e.clientY)
  }

  const handleWheelPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    updateHueFromPointer(e.clientX, e.clientY)
  }

  const wheelSize = 148
  const ringThickness = 22
  const thumbRadius = wheelSize / 2 - ringThickness / 2
  const hueRad = (hsv.h * Math.PI) / 180
  const thumbX = wheelSize / 2 + thumbRadius * Math.sin(hueRad)
  const thumbY = wheelSize / 2 - thumbRadius * Math.cos(hueRad)

  const currentHex = hsvToHex(hsv.h, hsv.s, hsv.v)
  const pureHueHex = hsvToHex(hsv.h, 100, 100)
  const satStartHex = hsvToHex(hsv.h, 0, hsv.v)
  const satEndHex = hsvToHex(hsv.h, 100, hsv.v)
  const valEndHex = hsvToHex(hsv.h, hsv.s, 100)

  return (
    <Popover.Root open={open} modal={false} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        aria-label="Custom pen color"
        aria-pressed={isCustomActive || open}
        title="Custom pen color"
        className="relative grid place-items-center overflow-hidden"
        style={{
          background:
            "conic-gradient(from 0deg, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000)",
        }}
      >
        <span
          aria-hidden="true"
          className="size-3 rounded-full border border-black/30 shadow-xs"
          style={{ background: color }}
        />
      </Popover.Trigger>

      <Popover.Portal container={container}>
        <Popover.Positioner
          positionMethod="fixed"
          align="start"
          side="bottom"
          sideOffset={8}
          collisionPadding={12}
          className="z-[100]"
        >
          <Popover.Popup
            className={cx(
              "w-[220px] rounded-xl border border-line bg-card p-3.5 text-foreground shadow-2xl outline-none",
            )}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">
                Custom color
              </span>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="size-3.5 rounded-full border border-line"
                  style={{ background: currentHex }}
                />
                {currentHex}
              </span>
            </div>

            {/* Circular hue wheel */}
            <div className="mb-3.5 flex justify-center">
              <div
                ref={wheelRef}
                role="slider"
                aria-label="Hue"
                aria-valuemin={0}
                aria-valuemax={360}
                aria-valuenow={hsv.h}
                tabIndex={0}
                onPointerDown={handleWheelPointerDown}
                onPointerMove={handleWheelPointerMove}
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                    e.preventDefault()
                    commitHsv({ ...hsv, h: (hsv.h + 5) % 360 })
                  } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                    e.preventDefault()
                    commitHsv({ ...hsv, h: (hsv.h + 355) % 360 })
                  }
                }}
                className="relative cursor-crosshair touch-none rounded-full select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                style={{
                  width: wheelSize,
                  height: wheelSize,
                  background:
                    "conic-gradient(from 0deg, #ff0000 0deg, #ffff00 60deg, #00ff00 120deg, #00ffff 180deg, #0000ff 240deg, #ff00ff 300deg, #ff0000 360deg)",
                }}
              >
                {/* Inner center cutout showing selected color */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-[22px] flex items-center justify-center rounded-full border border-line bg-card shadow-inner"
                >
                  <div
                    className="size-12 rounded-full border border-line shadow-sm"
                    style={{ background: currentHex }}
                  />
                </div>

                {/* Hue thumb */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md ring-1 ring-black/40"
                  style={{
                    left: thumbX,
                    top: thumbY,
                    background: pureHueHex,
                  }}
                />
              </div>
            </div>

            {/* Saturation & Brightness controls */}
            <div className="space-y-2.5">
              <label className="block space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-muted-foreground">
                    Saturation
                  </span>
                  <span className="tabular-nums text-foreground">{hsv.s}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={hsv.s}
                  aria-label="Saturation"
                  onChange={(e) =>
                    commitHsv({ ...hsv, s: Number(e.target.value) })
                  }
                  className="h-2.5 w-full cursor-pointer appearance-none rounded-full border border-line"
                  style={{
                    background: `linear-gradient(to right, ${satStartHex}, ${satEndHex})`,
                  }}
                />
              </label>

              <label className="block space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-muted-foreground">
                    Brightness
                  </span>
                  <span className="tabular-nums text-foreground">{hsv.v}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={hsv.v}
                  aria-label="Brightness"
                  onChange={(e) =>
                    commitHsv({ ...hsv, v: Number(e.target.value) })
                  }
                  className="h-2.5 w-full cursor-pointer appearance-none rounded-full border border-line"
                  style={{
                    background: `linear-gradient(to right, #000000, ${valEndHex})`,
                  }}
                />
              </label>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
