import { CalendarDays } from "lucide-react"
import DatePicker from "../../components/ui/DatePicker"
import { getManilaTodayKey } from "./ground-crew-model"

type DateFieldProps = {
  id: string
  label: string
  value: string
  min: string
  onChange: (value: string) => void
}

export default function DateField({ id, label, value, min, onChange }: DateFieldProps) {
  const displayDate = value
    ? new Date(value + "T12:00:00").toLocaleDateString("en-US", {
        month: "short", day: "numeric", year: "numeric",
      })
    : "Select date"

  return (
    <div className="date-field">
      <label className="field-label" htmlFor={id}>{label}</label>
      <DatePicker
        id={id}
        value={value}
        min={min}
        today={getManilaTodayKey()}
        onChange={onChange}
        aria-label={`${label}, ${displayDate}`}
        className={`date-field-trigger focus-visible:outline-2 focus-visible:outline-current ${value ? "" : "is-empty"}`}
      >
        <span>{displayDate}</span>
        <CalendarDays size={16} aria-hidden="true" />
      </DatePicker>
    </div>
  )
}
