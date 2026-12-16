export type LocationCapture = {
  status: "captured"
  latitude: number
  longitude: number
  accuracy: number
} | { status: "not-shared" }

export type StageRecord = {
  savedAt: Date
  location: LocationCapture
  completed: boolean
}

export function captureLocation(): Promise<LocationCapture> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve({ status: "not-shared" })
      return
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve({
          status: "captured",
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy: coords.accuracy,
        }),
      () => resolve({ status: "not-shared" }),
      { enableHighAccuracy: true, timeout: 10000 },
    )
  })
}

export function formatSavedAt(date: Date) {
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

export function describeLocation(location: LocationCapture) {
  return location.status === "captured"
    ? `Location captured (${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)} ±${Math.round(location.accuracy)} m)`
    : "Location not shared"
}
