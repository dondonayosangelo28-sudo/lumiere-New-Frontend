export function timeParts(value: string) {
  const [hour, minute] = (value || "12:00").split(":").map(Number)
  return { hour: hour % 12 || 12, minute, period: value && hour >= 12 ? "PM" : "AM" }
}

export function timeValue(hour: number, minute: number, period: string) {
  return `${String((hour % 12) + (period === "PM" ? 12 : 0)).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
}

export function parseTypedTime(text: string): string | null {
  const match = /^(\d{1,2}):([0-5]\d)\s*(AM|PM)?$/i.exec(text.trim())
  if (!match) return null
  const [, hourText, minuteText, period] = match
  const hour = Number(hourText)
  if (period) {
    return hour >= 1 && hour <= 12 ? timeValue(hour, Number(minuteText), period.toUpperCase()) : null
  }
  return hour <= 23 ? `${hourText.padStart(2, "0")}:${minuteText}` : null
}
