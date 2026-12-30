import type { Pin } from "../model"

export type PinCrop = NonNullable<Pin["crop"]>
export type CropRatio =
  | "free"
  | "original"
  | "square"
  | "4:5"
  | "4:3"
  | "3:4"
  | "16:9"
  | "9:16"
export type CropHandle = "nw" | "ne" | "sw" | "se"

export const FULL_CROP: PinCrop = { x: 0, y: 0, width: 100, height: 100 }
const MIN_SIZE = 5
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

const RATIO_VALUES: Record<Exclude<CropRatio, "free" | "original">, number> = {
  square: 1,
  "4:5": 4 / 5,
  "4:3": 4 / 3,
  "3:4": 3 / 4,
  "16:9": 16 / 9,
  "9:16": 9 / 16,
}

export function cropRatioInPercent(ratio: CropRatio, fullAspect: number, originalAspect: number) {
  if (ratio === "free") return null
  const target = ratio === "original" ? originalAspect : RATIO_VALUES[ratio]
  return target / fullAspect
}

export function fitCropRatio(crop: PinCrop, ratio: number): PinCrop {
  const width = Math.min(crop.width, crop.height * ratio)
  const height = width / ratio
  return { ...crop, x: crop.x + (crop.width - width) / 2, y: crop.y + (crop.height - height) / 2, width, height }
}

export function adjustCrop(crop: PinCrop, handle: "move" | CropHandle, dx: number, dy: number, ratio: number | null): PinCrop {
  if (handle === "move") {
    return { ...crop, x: clamp(crop.x + dx, 0, 100 - crop.width), y: clamp(crop.y + dy, 0, 100 - crop.height) }
  }

  const left = handle.endsWith("w")
  const top = handle.startsWith("n")
  const anchorX = left ? crop.x + crop.width : crop.x
  const anchorY = top ? crop.y + crop.height : crop.y
  const maxWidth = left ? anchorX : 100 - anchorX
  const maxHeight = top ? anchorY : 100 - anchorY
  const wantedWidth = crop.width + (left ? -dx : dx)
  const wantedHeight = crop.height + (top ? -dy : dy)
  let width = clamp(wantedWidth, Math.min(MIN_SIZE, maxWidth, crop.width), maxWidth)
  let height = clamp(wantedHeight, Math.min(MIN_SIZE, maxHeight, crop.height), maxHeight)
  if (ratio !== null) {
    const max = Math.min(maxWidth, maxHeight * ratio)
    const min = Math.min(MIN_SIZE, MIN_SIZE * ratio, max, crop.width)
    width = clamp((wantedWidth * ratio + wantedHeight) / (ratio + 1 / ratio), min, max)
    height = width / ratio
  }

  return { ...crop, x: left ? anchorX - width : anchorX, y: top ? anchorY - height : anchorY, width, height }
}

export function cropImageTransform(angle: number, aspect: number) {
  const radians = angle * Math.PI / 180
  const cosine = Math.abs(Math.cos(radians))
  const sine = Math.abs(Math.sin(radians))
  const cover = cosine + sine * Math.max(aspect, 1 / aspect)
  return `rotate(${angle}deg) scale(${cover})`
}

export function rotateOffset(x: number, y: number, angle: number) {
  const radians = angle * Math.PI / 180
  return [x * Math.cos(radians) - y * Math.sin(radians), x * Math.sin(radians) + y * Math.cos(radians)] as const
}

export function getCropImageBox(pin: Pin, renderedWidth: number, renderedHeight: number, pageHeight: number, originalAspect?: number) {
  const previous = pin.crop ?? FULL_CROP
  let width = renderedWidth / (previous.width / 100)
  let height = renderedHeight / (previous.height / 100)
  if (!pin.crop && originalAspect && pin.kind !== "frame") {
    width = Math.min(width, height * originalAspect)
    height = width / originalAspect
  }
  const [dx, dy] = cropOffset(pin, previous, width, height)
  return {
    width, height,
    centerX: pin.x * 8 + renderedWidth / 2 - dx,
    centerY: pin.y * pageHeight / 100 + renderedHeight / 2 - dy,
  }
}

export function cropOffset(pin: Pin, crop: PinCrop, fullWidth: number, fullHeight: number) {
  const x = (crop.x + crop.width / 2 - 50) * fullWidth / 100
  const y = (crop.y + crop.height / 2 - 50) * fullHeight / 100
  return rotateOffset(pin.flipX ? -x : x, pin.flipY ? -y : y, pin.rotation)
}
