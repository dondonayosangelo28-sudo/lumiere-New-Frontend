import { useLayoutEffect, useRef, useState, type AriaAttributes } from "react"

export function usePickerTyping(closePicker: () => void) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [typing, setTyping] = useState(false)

  function startTyping() {
    setTyping(true)
    closePicker()
  }

  function finishTyping(restoreFocus: boolean) {
    setTyping(false)
    if (restoreFocus) requestAnimationFrame(() => trigger.current?.focus())
  }

  return { trigger, typing, startTyping, finishTyping }
}

type Props = AriaAttributes & {
  value: string
  placeholder: string
  onCommit: (text: string) => string | void
  onFinish: (restoreFocus: boolean) => void
}

export default function PickerTextInput({
  value,
  placeholder,
  onCommit,
  onFinish,
  ...aria
}: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(value)
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [])

  return (
    <input
      {...aria}
      ref={input}
      type="text"
      autoComplete="off"
      spellCheck={false}
      value={draft}
      placeholder={placeholder}
      className="h-full w-0 min-w-0 flex-1 bg-transparent tabular-nums outline-none! placeholder:text-muted-foreground"
      onChange={(event) => {
        event.currentTarget.setCustomValidity("")
        setDraft(event.currentTarget.value)
      }}
      onBlur={() => {
        if (draft !== value) onCommit(draft.trim())
        onFinish(false)
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          onFinish(true)
        }
        if (event.key === "Enter") {
          event.preventDefault()
          const error = draft === value ? undefined : onCommit(draft.trim())
          if (error) {
            event.currentTarget.setCustomValidity(error)
            event.currentTarget.reportValidity()
          } else {
            onFinish(true)
          }
        }
      }}
    />
  )
}
