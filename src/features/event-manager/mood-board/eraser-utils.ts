import type { Pin } from "../model"

export interface Pt {
  x: number
  y: number
}

export const BOARD_W = 800
export const BOARD_H = 450

const EPS = 1e-6

const pinHeight = (p: Pin) =>
  p.height ?? (p.image ? p.width * 0.75 + 32 : 100)

function pinFrame(pin: Pin) {
  const xPx = (pin.x / 100) * BOARD_W
  const yPx = (pin.y / 100) * BOARD_H
  const w = pin.width
  const h = pinHeight(pin)
  const rad = ((pin.rotation ?? 0) * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const cx = xPx + w / 2
  const cy = yPx + h / 2
  return { w, h, cx, cy, cos, sin }
}

/** Converts a pin-local point (0..w, 0..h) to 800x450 page coordinates. */
export function localToPage(pin: Pin, lx: number, ly: number): Pt {
  const { w, h, cx, cy, cos, sin } = pinFrame(pin)
  const dx = lx - w / 2
  const dy = ly - h / 2
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  }
}

/** Converts an 800x450 page point to pin-local coordinates (0..w, 0..h). */
export function pageToLocal(pin: Pin, px: number, py: number): Pt {
  const { w, h, cx, cy, cos, sin } = pinFrame(pin)
  const dx = px - cx
  const dy = py - cy
  return {
    x: w / 2 + dx * cos + dy * sin,
    y: h / 2 - dx * sin + dy * cos,
  }
}

function distSq(a: Pt, b: Pt): number {
  const dx = a.x - b.x
  const dy = a.y - b.y
  return dx * dx + dy * dy
}

function pointToSegDistSq(p: Pt, a: Pt, b: Pt): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const lenSq = abx * abx + aby * aby
  if (lenSq <= EPS) return distSq(p, a)
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq),
  )
  const proj = { x: a.x + t * abx, y: a.y + t * aby }
  return distSq(p, proj)
}

function segToSegDistSq(a1: Pt, b1: Pt, a2: Pt, b2: Pt): number {
  const d1 = b1.x - a1.x
  const e1 = b1.y - a1.y
  const d2 = b2.x - a2.x
  const e2 = b2.y - a2.y
  const denom = d1 * e2 - e1 * d2
  if (Math.abs(denom) > EPS) {
    const dx = a2.x - a1.x
    const dy = a2.y - a1.y
    const s = (dx * e2 - dy * d2) / denom
    const t = (dx * e1 - dy * d1) / denom
    if (s >= 0 && s <= 1 && t >= 0 && t <= 1) return 0
  }
  return Math.min(
    pointToSegDistSq(a1, a2, b2),
    pointToSegDistSq(b1, a2, b2),
    pointToSegDistSq(a2, a1, b1),
    pointToSegDistSq(b2, a1, b1),
  )
}

/**
 * Returns true if the eraser segment [e0, e1] (in 800x450 page space)
 * intersects the draw pin's stroke path, accounting for stroke thickness.
 */
export function hitTestDrawPin(
  pin: Pin,
  e0: Pt,
  e1: Pt,
  tolerance = 6,
): boolean {
  if (pin.kind !== "draw" || pin.locked) return false
  const pts = pin.points ?? []
  if (pts.length < 2) return false

  const l0 = pageToLocal(pin, e0.x, e0.y)
  const l1 = pageToLocal(pin, e1.x, e1.y)
  const r = (pin.strokeWidth ?? 3) / 2 + tolerance
  const rSq = r * r

  if (pts.length < 4) {
    const p0 = { x: pts[0], y: pts[1] }
    return pointToSegDistSq(p0, l0, l1) <= rSq
  }

  for (let i = 0; i + 3 < pts.length; i += 2) {
    const a = { x: pts[i], y: pts[i + 1] }
    const b = { x: pts[i + 2], y: pts[i + 3] }
    if (segToSegDistSq(a, b, l0, l1) <= rSq) return true
  }
  return false
}

/**
 * Applies whole-stroke erasing to pins on `pageIndex` along [e0, e1].
 * Returns the original `pins` array reference if nothing was erased.
 */
export function applyStrokeEraser(
  pins: Pin[],
  pageIndex: number,
  e0: Pt,
  e1: Pt,
): Pin[] {
  let changed = false
  const next = pins.filter((p) => {
    if ((p.page ?? 0) !== pageIndex) return true
    if (hitTestDrawPin(p, e0, e1)) {
      changed = true
      return false
    }
    return true
  })
  return changed ? next : pins
}

function segmentDiskInterval(
  a: Pt,
  b: Pt,
  c: Pt,
  r: number,
): [number, number] | null {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const fx = a.x - c.x
  const fy = a.y - c.y
  const A = dx * dx + dy * dy
  if (A <= EPS) {
    return fx * fx + fy * fy <= r * r ? [0, 1] : null
  }
  const B = 2 * (fx * dx + fy * dy)
  const C = fx * fx + fy * fy - r * r
  const disc = B * B - 4 * A * C
  if (disc < 0) return null
  const sqrtD = Math.sqrt(disc)
  const t0 = Math.max(0, (-B - sqrtD) / (2 * A))
  const t1 = Math.min(1, (-B + sqrtD) / (2 * A))
  return t0 <= t1 ? [t0, t1] : null
}

function clipLinear(
  t0: number,
  t1: number,
  val0: number,
  dVal: number,
  minVal: number,
  maxVal: number,
): [number, number] | null {
  if (Math.abs(dVal) <= EPS) {
    return val0 >= minVal - EPS && val0 <= maxVal + EPS ? [t0, t1] : null
  }
  const a = (minVal - val0) / dVal
  const b = (maxVal - val0) / dVal
  const lo = Math.max(t0, Math.min(a, b))
  const hi = Math.min(t1, Math.max(a, b))
  return lo <= hi ? [lo, hi] : null
}

function segmentCapsuleInterval(
  a: Pt,
  b: Pt,
  e0: Pt,
  e1: Pt,
  r: number,
): [number, number] | null {
  const intervals: [number, number][] = []
  const d0 = segmentDiskInterval(a, b, e0, r)
  if (d0) intervals.push(d0)
  const ex = e1.x - e0.x
  const ey = e1.y - e0.y
  const eLen = Math.hypot(ex, ey)
  if (eLen > EPS) {
    const d1 = segmentDiskInterval(a, b, e1, r)
    if (d1) intervals.push(d1)
    const ux = ex / eLen
    const uy = ey / eLen
    const nx = -uy
    const ny = ux
    const abx = b.x - a.x
    const aby = b.y - a.y
    const u0 = (a.x - e0.x) * ux + (a.y - e0.y) * uy
    const du = abx * ux + aby * uy
    const n0 = (a.x - e0.x) * nx + (a.y - e0.y) * ny
    const dn = abx * nx + aby * ny
    let rect = clipLinear(0, 1, u0, du, 0, eLen)
    if (rect) rect = clipLinear(rect[0], rect[1], n0, dn, -r, r)
    if (rect) intervals.push(rect)
  }
  if (!intervals.length) return null
  let lo = intervals[0][0]
  let hi = intervals[0][1]
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i][0] < lo) lo = intervals[i][0]
    if (intervals[i][1] > hi) hi = intervals[i][1]
  }
  return [lo, hi]
}

function buildDrawPinFromLocalPoints(
  template: Pin,
  localPts: number[],
  id: string,
): Pin {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i + 1 < localPts.length; i += 2) {
    if (localPts[i] < minX) minX = localPts[i]
    if (localPts[i] > maxX) maxX = localPts[i]
    if (localPts[i + 1] < minY) minY = localPts[i + 1]
    if (localPts[i + 1] > maxY) maxY = localPts[i + 1]
  }

  const w = Math.max(24, maxX - minX)
  const h = Math.max(24, maxY - minY)
  const newLocalCenterX = minX + w / 2
  const newLocalCenterY = minY + h / 2

  const { w: oldW, h: oldH, cx: oldCx, cy: oldCy, cos, sin } = pinFrame(template)
  const dcx = newLocalCenterX - oldW / 2
  const dcy = newLocalCenterY - oldH / 2
  const newCx = oldCx + dcx * cos - dcy * sin
  const newCy = oldCy + dcx * sin + dcy * cos

  const xPx = newCx - w / 2
  const yPx = newCy - h / 2

  return {
    ...template,
    id,
    x: (xPx / BOARD_W) * 100,
    y: (yPx / BOARD_H) * 100,
    width: w,
    height: h,
    points: localPts.map((v, idx) => v - (idx % 2 === 0 ? minX : minY)),
  }
}

/**
 * Splits a single draw pin against an eraser capsule [e0, e1] (800x450 page coords)
 * with the given diameter. Returns `null` if untouched, or the replacement list of
 * 0 or more editable segment pins (preserving color, strokeWidth, opacity, rotation, page).
 */
export function splitDrawPinByCapsule(
  pin: Pin,
  e0: Pt,
  e1: Pt,
  diameter: number,
  makeId: () => string,
): Pin[] | null {
  if (pin.kind !== "draw" || pin.locked) return null
  const pts = pin.points ?? []
  if (pts.length < 2) return null

  const l0 = pageToLocal(pin, e0.x, e0.y)
  const l1 = pageToLocal(pin, e1.x, e1.y)
  const r = diameter / 2

  if (pts.length < 4) {
    const p0 = { x: pts[0], y: pts[1] }
    return pointToSegDistSq(p0, l0, l1) <= r * r ? [] : null
  }

  let changed = false
  const runs: number[][] = []
  let current: number[] | null = null

  const pushPt = (x: number, y: number) => {
    if (!current) {
      current = [x, y]
      runs.push(current)
    } else {
      const lx = current[current.length - 2]
      const ly = current[current.length - 1]
      if (Math.hypot(x - lx, y - ly) > 0.05) {
        current.push(x, y)
      }
    }
  }

  for (let i = 0; i + 3 < pts.length; i += 2) {
    const a = { x: pts[i], y: pts[i + 1] }
    const b = { x: pts[i + 2], y: pts[i + 3] }
    const hit = segmentCapsuleInterval(a, b, l0, l1, r)

    if (!hit) {
      pushPt(a.x, a.y)
      pushPt(b.x, b.y)
      continue
    }

    const [t0, t1] = hit
    if (t0 <= 1e-4 && t1 >= 1 - 1e-4) {
      changed = true
      current = null
      continue
    }

    changed = true
    if (t0 > 1e-4) {
      pushPt(a.x, a.y)
      pushPt(a.x + t0 * (b.x - a.x), a.y + t0 * (b.y - a.y))
      current = null
    } else {
      current = null
    }

    if (t1 < 1 - 1e-4) {
      current = [
        a.x + t1 * (b.x - a.x),
        a.y + t1 * (b.y - a.y),
        b.x,
        b.y,
      ]
      runs.push(current)
    }
  }

  if (!changed) return null

  const validRuns = runs.filter((run) => run.length >= 4)
  if (!validRuns.length) return []

  return validRuns.map((run, idx) =>
    buildDrawPinFromLocalPoints(pin, run, idx === 0 ? pin.id : makeId()),
  )
}

/**
 * Applies partial vector erasing to pins on `pageIndex` along [e0, e1].
 * Returns the original `pins` array reference if nothing was modified.
 */
export function applyPartialEraser(
  pins: Pin[],
  pageIndex: number,
  e0: Pt,
  e1: Pt,
  diameter: number,
  makeId: () => string,
): Pin[] {
  let changed = false
  const next: Pin[] = []
  for (const p of pins) {
    if ((p.page ?? 0) !== pageIndex) {
      next.push(p)
      continue
    }
    const split = splitDrawPinByCapsule(p, e0, e1, diameter, makeId)
    if (!split) {
      next.push(p)
    } else {
      changed = true
      next.push(...split)
    }
  }
  return changed ? next : pins
}
