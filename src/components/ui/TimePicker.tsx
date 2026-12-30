import { useEffect, useRef, useState, type AriaAttributes } from "react"
import { Popover } from "@base-ui/react/popover"
import { Clock3 } from "lucide-react"
import { Button, cx } from "./ui"
import { dropdownSurface } from "./Dropdown"
import { useCloseOnOverlay, useOverlayContainer } from "../overlay/OverlayLayer"
import { parseTypedTime, timeParts, timeValue } from "./timeValues"
import PickerTextInput, { usePickerTyping } from "./PickerTextInput"

function TimeColumn({
  label,
  options,
  value,
  disabledOptions,
  onChange,
}: {
  label: string
  options: string[]
  value: string
  disabledOptions?: Set<string>
  onChange: (value: string) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('[aria-checked="true"]')
      ?.scrollIntoView({ block: "nearest" })
  }, [value])
  return (
    <div
      ref={list}
      role="radiogroup"
      aria-label={label}
      className="time-picker-column max-h-64 space-y-1 overflow-y-auto overscroll-contain"
    >
      {options.map((option, index) => {
        const isDisabled = disabledOptions?.has(option) ?? false
        return (
          <Button
            key={option}
            type="button"
            variant="ghost"
            role="radio"
            aria-checked={value === option}
            disabled={isDisabled}
            tabIndex={value === option || (!value && index === 0) ? 0 : -1}
            onClick={() => onChange(option)}
            onKeyDown={(event) => {
              const delta =
                event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0
              if (!delta) return
              event.preventDefault()
              for (let step = 1; step <= options.length; step++) {
                const next =
                  (index + delta * step + options.length) % options.length
                if (!disabledOptions?.has(options[next])) {
                  onChange(options[next])
                  requestAnimationFrame(() =>
                    list.current
                      ?.querySelectorAll<HTMLElement>('[role="radio"]')
                      [next]?.focus(),
                  )
                  break
                }
              }
            }}
            className={cx(
              "h-8 w-full rounded-md px-0 text-sm tabular-nums focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-fg/30 disabled:opacity-30",
              value === option
                ? "bg-fg/15 font-semibold"
                : "font-medium text-muted-foreground hover:text-foreground",
            )}
          >
            {option}
          </Button>
        )
      })}
    </div>
  )
}

type Props = AriaAttributes & {
  value: string
  onChange: (value: string) => void
  max?: string
  disabled?: boolean
  className?: string
  editable?: boolean
}

export default function TimePicker({
  value,
  onChange,
  max,
  disabled,
  className,
  editable,
  ...aria
}: Props) {
  const [open, setOpen] = useState(false)
  const { trigger, typing, startTyping, finishTyping } = usePickerTyping(() => setOpen(false))
  const container = useOverlayContainer()
  const popup = useRef<HTMLDivElement>(null)
  const { hour, minute, period } = timeParts(value)
  const hasTime = !!value
  const hourText = hasTime ? String(hour).padStart(2, "0") : ""
  const minuteText = hasTime ? String(minute).padStart(2, "0") : ""
  const periodText = hasTime ? period : ""
  const displayTime = hasTime ? `${hourText}:${minuteText} ${period}` : ""
  const fieldClass = "flex h-10 w-full items-center justify-between gap-1 rounded-md border border-line bg-field px-2 text-sm text-foreground outline-none dark:border-fg/[0.06] dark:bg-fg/[0.08]"
  const clockIcon = <Clock3 size={16} aria-hidden className="shrink-0 text-muted-foreground" />
  useCloseOnOverlay(() => setOpen(false))
  return (
    <Popover.Root open={open} modal={false} onOpenChange={setOpen}>
      <Popover.Trigger
        ref={trigger}
        {...aria}
        disabled={disabled}
        hidden={typing}
        aria-keyshortcuts={editable ? "F2" : undefined}
        onDoubleClick={editable ? startTyping : undefined}
        onKeyDown={editable ? (event) => {
          if (event.key !== "F2") return
          event.preventDefault()
          startTyping()
        } : undefined}
        className={cx(
          fieldClass,
          "focus-visible:ring-2 focus-visible:ring-fg/30 disabled:cursor-default disabled:opacity-60",
          className,
          typing && "hidden!",
        )}
      >
        <span
          className={cx(
            "whitespace-nowrap tabular-nums",
            !hasTime && "text-muted-foreground",
          )}
        >
          {displayTime || "--:-- --"}
        </span>
        {clockIcon}
      </Popover.Trigger>
      {typing && (
        <div className={cx(fieldClass, "focus-within:ring-2 focus-within:ring-fg/30", className)}>
          <PickerTextInput
            {...aria}
            value={displayTime}
            placeholder="--:-- --"
            onFinish={finishTyping}
            onCommit={(text) => {
              const next = parseTypedTime(text)
              if (next === null) return "Enter a valid time, such as 04:00 AM."
              if (max && next > max) return "Choose a time at or before the scheduled event start."
              onChange(next)
            }}
          />
          {clockIcon}
        </div>
      )}
      <Popover.Portal container={container}>
        <Popover.Positioner
          align="start"
          sideOffset={5}
          collisionPadding={8}
          className="z-[100] max-w-full"
        >
          <Popover.Popup
            ref={popup}
            aria-label="Select time"
            finalFocus={typing ? false : undefined}
            initialFocus={() =>
              popup.current?.querySelector<HTMLButtonElement>(
                '[aria-checked="true"]',
              ) ??
              popup.current?.querySelector<HTMLElement>('[role="radio"]') ??
              popup.current
            }
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault()
                event.stopPropagation()
                setOpen(false)
              }
            }}
            className={cx(
              dropdownSurface,
              "w-44 max-w-full max-h-[var(--available-height)] p-1.5 outline-none",
            )}
          >
            <div className="grid grid-cols-3 gap-1">
              {(() => {
                const hourOptions = Array.from({ length: 12 }, (_, i) =>
                  String(i + 1).padStart(2, "0"),
                )
                const minuteOptions = Array.from({ length: 60 }, (_, i) =>
                  String(i).padStart(2, "0"),
                )
                const periodOptions = ["AM", "PM"]
                const clampToMax = (candidate: string) =>
                  max && candidate > max ? max : candidate
                const disabledHours = max
                  ? new Set(
                      hourOptions.filter(
                        (opt) => timeValue(Number(opt), 0, period) > max,
                      ),
                    )
                  : undefined
                const disabledMinutes = max
                  ? new Set(
                      minuteOptions.filter(
                        (opt) => timeValue(hour, Number(opt), period) > max,
                      ),
                    )
                  : undefined
                const disabledPeriods = max
                  ? new Set(
                      periodOptions.filter((opt) =>
                        opt === "PM" ? max < "12:00" : false,
                      ),
                    )
                  : undefined
                return (
                  <>
                    <TimeColumn
                      label="Hour"
                      options={hourOptions}
                      value={hourText}
                      disabledOptions={disabledHours}
                      onChange={(next) =>
                        onChange(clampToMax(timeValue(Number(next), minute, period)))
                      }
                    />
                    <TimeColumn
                      label="Minute"
                      options={minuteOptions}
                      value={minuteText}
                      disabledOptions={disabledMinutes}
                      onChange={(next) =>
                        onChange(clampToMax(timeValue(hour, Number(next), period)))
                      }
                    />
                    <TimeColumn
                      label="AM or PM"
                      options={periodOptions}
                      value={periodText}
                      disabledOptions={disabledPeriods}
                      onChange={(next) =>
                        onChange(clampToMax(timeValue(hour, minute, next)))
                      }
                    />
                  </>
                )
              })()}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
