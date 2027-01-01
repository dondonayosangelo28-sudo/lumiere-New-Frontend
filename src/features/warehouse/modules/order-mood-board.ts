import { newBrief, type Brief, type Pin } from "../../event-manager/model"
import type { WarehouseOrderRequest } from "../../../operations/store"
import { currentAccountLookup } from "../../../operations/identity-helpers"
import { normalizeAccountId, resolveAccountByEmailUnambiguously } from "../../../auth/identity"

export const EVENT_MANAGER_STORAGE_PREFIX_V2 = "lumiere-event-manager-preview-v2:"
export const EVENT_MANAGER_STORAGE_PREFIX = "lumiere-event-manager-preview-v1:"

export function resolveApprovedOrderMoodBoardBrief(
  order?: WarehouseOrderRequest,
): Brief | null {
  if (!order) return null
  // Use the same allowlist for legacy pitches. Never return a private pitch brief.
  const warehouseBrief = (legacy?: Brief): Brief => {
    const orderPins = order.moodBoardPins ?? legacy?.pins ?? []
    const orderPages = order.moodBoardPages ?? legacy?.boardPages ?? []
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
      notes: order.moodBoardNotes ?? legacy?.notes ?? "",
      pins: orderPins.map((p) => ({ ...p })) as Pin[],
      ...(orderPages.length > 0
        ? { boardPages: orderPages.map((pg) => ({ ...pg })) }
        : {}),
    }
  }

  if (order.moodBoardPins !== undefined || order.moodBoardPages !== undefined) {
    return warehouseBrief()
  }

  const targetProjectId = order.projectId?.trim() || order.eventId
  if (typeof window !== "undefined" && targetProjectId) {
    try {
      const owner = normalizeAccountId(order.approvedByAccountId) ??
        resolveAccountByEmailUnambiguously(order.approvedByEmail, currentAccountLookup())?.id
      if (!owner) return null
      const key = EVENT_MANAGER_STORAGE_PREFIX_V2 + owner
      const raw = window.localStorage.getItem(key)
      if (!raw) return null
      const parsed = JSON.parse(raw) as Array<{
        project?: { id?: string; status?: string; brief?: Brief }
      }>
      if (!Array.isArray(parsed)) return null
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
        return warehouseBrief(emBrief)
      }
    } catch {
      // Fall back to null if Event Manager storage is unreadable.
    }
  }

  return null
}
