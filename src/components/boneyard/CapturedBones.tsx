import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { normalizeBone, type Bone, type ResponsiveBones, type SkeletonResult } from 'boneyard-js'

const captures = import.meta.glob<ResponsiveBones>('../../bones/*.bones.json', {
  eager: true,
  import: 'default',
})

function selectCapture(data: ResponsiveBones, width: number): SkeletonResult | undefined {
  // The desktop shell starts at lg, even though its representative capture is 1280px.
  const widths = Object.keys(data.breakpoints).map(Number).sort((a, b) => b - a)
  const match = widths.find(bp => width >= (bp === 1280 ? 1024 : bp))
  return data.breakpoints[match ?? widths[widths.length - 1]]
}

function placeholderStyle(bone: Bone, layout: SkeletonResult): CSSProperties {
  const capturedWidth = layout.width * bone.w / 100
  const box = {
    left: `${bone.x}%`,
    top: bone.y,
    width: `${bone.w}%`,
    height: bone.h,
    borderRadius: bone.r,
  }
  if (bone.r === '50%' && Math.abs(capturedWidth - bone.h) < 4) {
    // Keep icons centered inside their surfaces when the page gets wider.
    return { ...box, left: `${bone.x + bone.w / 2}%`, width: bone.h, transform: 'translateX(-50%)' }
  }
  if (bone.c) return box

  // Boneyard assigns a zero radius to whole table cells, including their padding.
  if (bone.r === 0 && bone.h >= 14) {
    const inset = Math.min(16, capturedWidth * 0.15) / layout.width * 100
    return {
      left: `${bone.x + inset}%`,
      top: bone.y + (bone.h - 12) / 2,
      width: `${bone.w - 2 * inset}%`,
      height: 12,
      maxWidth: 136,
      borderRadius: 6,
    }
  }
  // Leave vertical space between adjacent text lines and wrapped table values.
  const fieldHeight = bone.h === 40 || bone.h === 44
  if (bone.r === 8 && bone.h >= 14 && bone.h <= 64 && !fieldHeight && capturedWidth > bone.h * 1.5) {
    const height = Math.min(20, Math.round(bone.h * 0.56))
    return { ...box, top: bone.y + (bone.h - height) / 2, height, maxWidth: bone.h * 10 }
  }
  return box
}

export default function CapturedBones({ name, select, fallback }: {
  name: string
  select: 'viewport' | 'container'
  fallback?: ReactNode
}) {
  const host = useRef<HTMLDivElement>(null)
  const data = captures[`../../bones/${name}.bones.json`]
  const [width, setWidth] = useState(() => window.innerWidth)

  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    if (select === 'container') {
      const measure = () => setWidth(el.clientWidth)
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(el)
      return () => observer.disconnect()
    }
    const measure = () => setWidth(window.innerWidth)
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [select])

  const layout = data && selectCapture(data, width)
  return (
    <div
      ref={host}
      data-boneyard-overlay=""
      aria-hidden="true"
      inert
      className="relative isolate overflow-hidden"
      style={{ height: layout?.height }}
    >
      {layout?.bones.length ? layout.bones.map((raw, index) => {
        const bone = normalizeBone(raw)
        if (bone.x >= 100 || bone.x + bone.w <= 0 || bone.y >= layout.height || bone.y + bone.h <= 0) return null
        // A whole clickable card is captured as one button, with no child text.
        const card = !bone.c && typeof bone.r === 'number' && bone.r >= 10 &&
          bone.h >= 64 && layout.width * bone.w / 100 >= 85
        return (
          <span
            key={index}
            data-boneyard-bone={bone.c || card ? 'surface' : 'detail'}
            style={placeholderStyle(bone, layout)}
          >
            {card && (
              <span className="absolute inset-3 flex flex-col justify-center gap-3">
                {bone.h > 200 && <span className="flex-1 rounded-lg bg-line" />}
                <span className="h-3.5 w-1/2 max-w-48 rounded-md bg-[var(--bone-fill)]" />
                <span className="h-2.5 w-3/4 max-w-64 rounded-md bg-[var(--bone-fill)]" />
              </span>
            )}
          </span>
        )
      }) : fallback ?? <div className="h-4 w-32 rounded bg-[var(--bone-fill)]" />}
    </div>
  )
}
