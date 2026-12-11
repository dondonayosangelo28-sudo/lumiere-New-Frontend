import {
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import { useCloseOnOverlay, useOverlayContainer } from '../overlay/OverlayLayer'
import { cx } from './ui'

function isElementTruncated(root: HTMLElement | null): boolean {
  if (!root) return false
  const isClipped = (el: HTMLElement) =>
    el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
  if (isClipped(root)) return true
  const descendants = root.querySelectorAll<HTMLElement>(
    '[data-tooltip-truncate], .truncate, .line-clamp-1, .line-clamp-2, span, b, p',
  )
  for (const child of descendants) {
    if (isClipped(child)) return true
  }
  return false
}

export type TooltipProps = {
  content: ReactNode
  children: ReactElement<Record<string, unknown>>
  side?: 'top' | 'bottom' | 'left' | 'right'
  align?: 'start' | 'center' | 'end'
  sideOffset?: number
  disabled?: boolean
  onlyWhenTruncated?: boolean
  delay?: number
  className?: string
}

/**
 * Shared Lumière tooltip built on Base UI Tooltip + OverlayLayer portal context.
 * Opens on pointer hover and keyboard focus, wraps long text, stays within the
 * viewport, and supports showing only when the trigger text is truncated.
 */
export default function Tooltip({
  content,
  children,
  side = 'top',
  align = 'center',
  sideOffset = 6,
  disabled = false,
  onlyWhenTruncated = false,
  delay = 250,
  className,
}: TooltipProps) {
  const container = useOverlayContainer()
  const triggerRef = useRef<HTMLElement | null>(null)
  const [open, setOpen] = useState(false)

  useCloseOnOverlay(() => setOpen(false))

  useEffect(() => {
    if (disabled || !content) setOpen(false)
  }, [disabled, content])

  if (disabled || content === null || content === undefined || content === '') {
    return children
  }

  return (
    <BaseTooltip.Provider delay={delay} closeDelay={0}>
      <BaseTooltip.Root
        open={open}
        onOpenChange={(next) => {
          if (next && onlyWhenTruncated && !isElementTruncated(triggerRef.current)) {
            return
          }
          setOpen(next)
        }}
      >
        <BaseTooltip.Trigger
          ref={(node: HTMLElement | null) => {
            triggerRef.current = node
          }}
          delay={delay}
          render={children}
        />
        <BaseTooltip.Portal container={container}>
          <BaseTooltip.Positioner
            side={side}
            align={align}
            sideOffset={sideOffset}
            collisionPadding={8}
            className="pointer-events-none z-[110] max-w-[calc(100vw-16px)]"
          >
            <BaseTooltip.Popup
              className={cx(
                'pointer-events-none max-w-[min(20rem,calc(100vw-16px))] rounded-lg border border-line bg-popover px-2.5 py-1.5 text-xs font-medium leading-4 text-popover-foreground shadow-xl whitespace-normal break-words outline-none animate-pop',
                className,
              )}
            >
              {content}
            </BaseTooltip.Popup>
          </BaseTooltip.Positioner>
        </BaseTooltip.Portal>
      </BaseTooltip.Root>
    </BaseTooltip.Provider>
  )
}
