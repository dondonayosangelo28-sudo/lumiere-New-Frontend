import { useEffect, useState } from "react"

const minuteMs = 60_000

export function toDateKey(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${date.getFullYear()}-${month}-${day}`
}

export function addDays(dateKey: string, days: number) {
  const [year, month, day] = dateKey.split("-").map(Number)
  return toDateKey(new Date(year, month - 1, day + days))
}

function dateFromKey(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number)
  return new Date(year, month - 1, day)
}

export function useNow() {
  const [now, setNow] = useState<Date | null>(null)
  useEffect(() => {
    const refresh = () => setNow(new Date())
    refresh()
    const interval = window.setInterval(refresh, minuteMs)
    let midnightTimer: number
    const scheduleMidnightRefresh = () => {
      const current = new Date()
      const nextMidnight = new Date(
        current.getFullYear(),
        current.getMonth(),
        current.getDate() + 1,
      ).getTime()
      midnightTimer = window.setTimeout(
        () => {
          refresh()
          scheduleMidnightRefresh()
        },
        nextMidnight - current.getTime() + 25,
      )
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") refresh()
    }
    scheduleMidnightRefresh()
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      window.clearInterval(interval)
      window.clearTimeout(midnightTimer)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [])
  return now
}

export const eyebrowDate = (now: Date) =>
  now
    .toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    })
    .toUpperCase()

export function greetingFor(now: Date) {
  const hour = now.getHours()
  if (hour < 12) return "Good morning"
  if (hour < 18) return "Good afternoon"
  return "Good evening"
}

export const shortDate = (dateKey: string) =>
  dateFromKey(dateKey).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  })

export function eventDateLabel(dateKey: string, todayKey: string) {
  const fullDate = dateFromKey(dateKey).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  })
  if (dateKey === todayKey) return `Today, ${fullDate}`
  if (dateKey === addDays(todayKey, 1)) return `Tomorrow, ${fullDate}`
  return fullDate
}

export function formatActivityTime(at: number, now: Date) {
  const date = new Date(at)
  const time = date.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  })
  const dateKey = toDateKey(date)
  const todayKey = toDateKey(now)
  const day =
    dateKey === todayKey
      ? "Today"
      : dateKey === addDays(todayKey, -1)
        ? "Yesterday"
        : date.toLocaleDateString("en-US", { month: "short", day: "numeric" })
  return `${day}, ${time}`
}
