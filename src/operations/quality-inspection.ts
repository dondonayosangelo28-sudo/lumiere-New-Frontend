const STORAGE_KEY = "lumiere.quality-inspection"

export const qualityInspectionAvailable =
  import.meta.env.DEV ||
  import.meta.env.MODE === "qa" ||
  import.meta.env.VITE_ENABLE_PROTOTYPE_TOOLS === "true"

export const qualityInspectionEnabled =
  qualityInspectionAvailable &&
  typeof window !== "undefined" &&
  window.localStorage.getItem(STORAGE_KEY) === "on"

export function toggleQualityInspection() {
  if (!qualityInspectionAvailable) return
  if (qualityInspectionEnabled) window.localStorage.removeItem(STORAGE_KEY)
  else window.localStorage.setItem(STORAGE_KEY, "on")
  window.location.reload()
}
