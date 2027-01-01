import { useCallback, useEffect, useRef, useState, type HTMLAttributes } from "react"
import { cx } from "./ui"

const trackPadding = 2

export function useScrollIndicator(getElement: () => Element | null) {
  const [thumb, setThumb] = useState<{ height: number; top: number } | null>(null)
  const [visible, setVisible] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  const sync = useCallback(() => {
    const element = getElement()
    const range = element ? element.scrollHeight - element.clientHeight : 0
    if (!element || range <= 1) {
      setThumb(null)
      setVisible(false)
      return false
    }

    const track = Math.max(0, element.clientHeight - trackPadding * 2)
    const height = Math.min(track, Math.max(24, element.clientHeight / element.scrollHeight * track))
    const progress = Math.min(1, Math.max(0, element.scrollTop / range))
    const top = trackPadding + progress * (track - height)
    setThumb((previous) =>
      previous && Math.abs(previous.height - height) < 0.5 && Math.abs(previous.top - top) < 0.5
        ? previous
        : { height, top },
    )
    return true
  }, [getElement])

  const onScroll = useCallback(() => {
    window.clearTimeout(timer.current)
    if (!sync()) return
    setVisible(true)
    timer.current = window.setTimeout(() => setVisible(false), 900)
  }, [sync])

  useEffect(() => () => window.clearTimeout(timer.current), [])
  return { thumb, visible, sync, onScroll }
}

export default function ScrollIndicator({ thumb, visible, className, thumbProps }: Pick<ReturnType<typeof useScrollIndicator>, "thumb" | "visible"> & {
  className: string
  thumbProps?: HTMLAttributes<HTMLDivElement>
}) {
  if (!thumb) return null
  return (
    <div aria-hidden={thumbProps ? undefined : true} className={cx(
      "pointer-events-none inset-y-0 right-0 flex justify-end transition-opacity duration-300 motion-reduce:transition-none",
      thumbProps ? "w-3 focus-within:opacity-100" : "w-1.5",
      visible ? "opacity-100" : "opacity-0",
      className,
    )}>
      <div
        {...thumbProps}
        className={cx("flex justify-end", thumbProps?.className)}
        style={{ height: thumb.height, transform: `translateY(${thumb.top}px)` }}
      >
        <div className={cx("rounded-full bg-foreground/25", thumbProps ? "w-1.5" : "w-1")} />
      </div>
    </div>
  )
}

const getPageScrollElement = () => document.scrollingElement

export function PageScrollIndicator({ controlsId }: { controlsId: string }) {
  const { thumb, visible, sync, onScroll } = useScrollIndicator(getPageScrollElement)
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ pointerId: number; startY: number; startScrollTop: number } | null>(null)
  useEffect(() => {
    sync()
    const revealAtEdge = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.clientX >= window.innerWidth - 12) onScroll()
    }
    window.addEventListener("scroll", onScroll, { passive: true })
    window.addEventListener("resize", sync)
    window.addEventListener("pointermove", revealAtEdge, { passive: true })
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync)
    observer?.observe(document.body)
    return () => {
      window.removeEventListener("scroll", onScroll)
      window.removeEventListener("resize", sync)
      window.removeEventListener("pointermove", revealAtEdge)
      observer?.disconnect()
    }
  }, [onScroll, sync])

  if (!thumb) return null
  const element = getPageScrollElement()
  if (!element) return null
  const scrollRange = element.scrollHeight - element.clientHeight
  const thumbTravel = element.clientHeight - 2 * trackPadding - thumb.height
  const shown = visible || dragging
  const endDrag = (pointerId: number) => {
    if (drag.current?.pointerId !== pointerId) return
    drag.current = null
    setDragging(false)
    onScroll()
  }

  return (
    <ScrollIndicator
      thumb={thumb}
      visible={shown}
      className="fixed z-50"
      thumbProps={{
        role: "scrollbar",
        tabIndex: 0,
        "aria-label": "Page scroll",
        "aria-controls": controlsId,
        "aria-orientation": "vertical",
        "aria-valuemin": 0,
        "aria-valuemax": 100,
        "aria-valuenow": Math.round(Math.min(1, Math.max(0, (thumb.top - trackPadding) / (thumbTravel || 1))) * 100),
        className: cx(
          "w-full touch-none select-none cursor-grab active:cursor-grabbing focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:pointer-events-auto [&>div]:transition-colors hover:[&>div]:bg-foreground/45",
          shown && "pointer-events-auto",
        ),
        onPointerDown: (event) => {
          if (event.button !== 0 || drag.current || thumbTravel <= 0) return
          event.preventDefault()
          drag.current = { pointerId: event.pointerId, startY: event.clientY, startScrollTop: element.scrollTop }
          setDragging(true)
          event.currentTarget.setPointerCapture(event.pointerId)
        },
        onPointerMove: (event) => {
          const active = drag.current
          if (active?.pointerId !== event.pointerId || thumbTravel <= 0) return
          const target = active.startScrollTop + (event.clientY - active.startY) * scrollRange / thumbTravel
          element.scrollTop = Math.min(scrollRange, Math.max(0, target))
        },
        onPointerUp: (event) => endDrag(event.pointerId),
        onPointerCancel: (event) => endDrag(event.pointerId),
        onLostPointerCapture: (event) => endDrag(event.pointerId),
        onKeyDown: (event) => {
          const positions: Record<string, number> = {
            ArrowUp: element.scrollTop - 40,
            ArrowDown: element.scrollTop + 40,
            PageUp: element.scrollTop - element.clientHeight,
            PageDown: element.scrollTop + element.clientHeight,
            Home: 0,
            End: scrollRange,
          }
          if (!Object.prototype.hasOwnProperty.call(positions, event.key)) return
          event.preventDefault()
          element.scrollTop = positions[event.key]
        },
      }}
    />
  )
}

export function ElementScrollIndicator({
  getElement,
  label = "Scroll",
  controlsId,
  className = "absolute z-10",
  deps = [],
}: {
  getElement: () => Element | null
  label?: string
  controlsId?: string
  className?: string
  deps?: readonly unknown[]
}) {
  const { thumb, visible, sync, onScroll } = useScrollIndicator(getElement)
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ pointerId: number; startY: number; startScrollTop: number } | null>(null)

  useEffect(() => {
    sync()
    const element = getElement()
    if (!element) return
    const revealAtEdge = (event: Event) => {
      const pointer = event as PointerEvent
      if (pointer.pointerType !== "mouse") return
      const rect = element.getBoundingClientRect()
      if (
        pointer.clientX >= rect.right - 14 &&
        pointer.clientX <= rect.right + 4 &&
        pointer.clientY >= rect.top &&
        pointer.clientY <= rect.bottom
      ) {
        onScroll()
      }
    }
    element.addEventListener("scroll", onScroll, { passive: true })
    element.addEventListener("pointermove", revealAtEdge, { passive: true })
    window.addEventListener("resize", sync)
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync)
    observer?.observe(element)
    return () => {
      element.removeEventListener("scroll", onScroll)
      element.removeEventListener("pointermove", revealAtEdge)
      window.removeEventListener("resize", sync)
      observer?.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getElement, onScroll, sync, ...deps])

  if (!thumb) return null
  const element = getElement()
  if (!element) return null
  const scrollRange = element.scrollHeight - element.clientHeight
  const thumbTravel = element.clientHeight - 2 * trackPadding - thumb.height
  const shown = visible || dragging
  const endDrag = (pointerId: number) => {
    if (drag.current?.pointerId !== pointerId) return
    drag.current = null
    setDragging(false)
    onScroll()
  }

  return (
    <ScrollIndicator
      thumb={thumb}
      visible={shown}
      className={className}
      thumbProps={{
        role: "scrollbar",
        tabIndex: 0,
        "aria-label": label,
        "aria-controls": controlsId,
        "aria-orientation": "vertical",
        "aria-valuemin": 0,
        "aria-valuemax": 100,
        "aria-valuenow": Math.round(
          Math.min(1, Math.max(0, (thumb.top - trackPadding) / (thumbTravel || 1))) * 100,
        ),
        className: cx(
          "w-full touch-none select-none cursor-grab active:cursor-grabbing focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:pointer-events-auto [&>div]:transition-colors hover:[&>div]:bg-foreground/45",
          shown && "pointer-events-auto",
        ),
        onPointerDown: (event) => {
          if (event.button !== 0 || drag.current || thumbTravel <= 0) return
          event.preventDefault()
          drag.current = {
            pointerId: event.pointerId,
            startY: event.clientY,
            startScrollTop: element.scrollTop,
          }
          setDragging(true)
          event.currentTarget.setPointerCapture(event.pointerId)
        },
        onPointerMove: (event) => {
          const active = drag.current
          if (active?.pointerId !== event.pointerId || thumbTravel <= 0) return
          const target =
            active.startScrollTop + ((event.clientY - active.startY) * scrollRange) / thumbTravel
          element.scrollTop = Math.min(scrollRange, Math.max(0, target))
        },
        onPointerUp: (event) => endDrag(event.pointerId),
        onPointerCancel: (event) => endDrag(event.pointerId),
        onLostPointerCapture: (event) => endDrag(event.pointerId),
        onKeyDown: (event) => {
          const positions: Record<string, number> = {
            ArrowUp: element.scrollTop - 40,
            ArrowDown: element.scrollTop + 40,
            PageUp: element.scrollTop - element.clientHeight,
            PageDown: element.scrollTop + element.clientHeight,
            Home: 0,
            End: scrollRange,
          }
          if (!Object.prototype.hasOwnProperty.call(positions, event.key)) return
          event.preventDefault()
          element.scrollTop = positions[event.key]
        },
      }}
    />
  )
}
