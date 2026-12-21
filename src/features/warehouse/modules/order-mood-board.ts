import { newBrief, type Brief, type Pin } from "../../event-manager/model"
import type { WarehouseOrderRequest } from "../../../operations/store"

export const EVENT_MANAGER_STORAGE_PREFIX = "lumiere-event-manager-preview-v1:"

export function resolveApprovedOrderMoodBoardBrief(
  order?: WarehouseOrderRequest,
): Brief | null {
  if (!order) return null
  const hasOrderBoardData =
    order.moodBoardPins !== undefined || order.moodBoardPages !== undefined

  if (hasOrderBoardData) {
    const orderPins = order.moodBoardPins ?? []
    const orderPages = order.moodBoardPages ?? []
    return {
      ...newBrief(order.eventId),
      title: order.eventTitle,
      client: order.clientName,
      clientEmail: order.clientEmail ?? "",
      start: order.startDateTime,
      end: order.endDateTime,
      venue: order.venue,
      pax: order.pax,
      theme: order.theme,
      notes: order.moodBoardNotes ?? "",
      pins: orderPins.map((p) => ({ ...p })) as Pin[],
      ...(orderPages.length > 0
        ? { boardPages: orderPages.map((pg) => ({ ...pg })) }
        : {}),
    }
  }

  const targetProjectId = order.projectId?.trim() || order.eventId
  if (typeof window !== "undefined" && targetProjectId) {
    try {
      const candidateKeys: string[] = []
      const preferredEmail = order.approvedByEmail?.trim().toLowerCase()
      if (preferredEmail) {
        candidateKeys.push(`${EVENT_MANAGER_STORAGE_PREFIX}${preferredEmail}`)
      }
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i)
        if (
          k &&
          k.startsWith(EVENT_MANAGER_STORAGE_PREFIX) &&
          !candidateKeys.includes(k)
        ) {
          candidateKeys.push(k)
        }
      }
      for (const key of candidateKeys) {
        try {
          const raw = window.localStorage.getItem(key)
          if (!raw) continue
          const parsed = JSON.parse(raw) as Array<{
            project?: { id?: string; status?: string; brief?: Brief }
          }>
          if (!Array.isArray(parsed)) continue
          const match = parsed.find(
            (entry) =>
              entry?.project?.id === targetProjectId &&
              entry.project.status === "approved" &&
              entry.project.brief,
          )
          const emBrief = match?.project?.brief
          if (
            emBrief &&
            (emBrief.pins !== undefined || emBrief.boardPages !== undefined)
          ) {
            return emBrief
          }
        } catch {
          // Skip malformed storage entry and continue searching remaining entries.
        }
      }
    } catch {
      // Fall back to null if Event Manager storage is unreadable.
    }
  }

  return null
}
