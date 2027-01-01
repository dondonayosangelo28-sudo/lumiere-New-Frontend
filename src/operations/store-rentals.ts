import { v51ContractApis } from "./apiClients"
import { mutateOperationsStoreCoordinated, type OpsActor } from "./store-core"
import { matchesAccountRef, resolveOpsAccountId } from "./identity-helpers"

/**
 * D08 & Scenario 5, 7, 8 — Direct-to-Venue Rental Receipt Verification at Venue Arrival:
 * Only the currently designated Team Lead can verify the supplier's delivered items and quantities
 * at the venue and record any discrepancy against the rental record.
 */
export async function recordDirectVenueRentalReceipt(
  actor: OpsActor,
  payload: {
    eventId: string
    rentalId: string
    deliveredQty: number
    discrepancyNotes: string
    photoUrl?: string
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }

    if (!matchesAccountRef({ accountId: order.teamLeadAccountId, email: order.teamLeadEmail }, actor)) {
      return {
        ok: false,
        error: `Only the currently designated Team Lead (${order.teamLeadName || "Unassigned"}) can record direct-to-venue rental receipt confirmations.`,
      }
    }

    const rental = order.rentals.find((r) => r.id === payload.rentalId)
    if (!rental) return { ok: false, error: "Rental record not found." }

    const hasDiscrepancy =
      payload.deliveredQty !== rental.ApprovedRequestedQty ||
      Boolean(payload.discrepancyNotes.trim())

    rental.venueReceipt = {
      deliveredQty: Math.max(0, payload.deliveredQty),
      hasDiscrepancy,
      discrepancyNotes:
        payload.discrepancyNotes.trim() ||
        (hasDiscrepancy
          ? `Delivered ${payload.deliveredQty} of ${rental.ApprovedRequestedQty} requested units.`
          : "Full requested rental quantity delivered directly to venue in good condition."),
      photoUrl: payload.photoUrl?.trim(),
      verifiedByAccountId: resolveOpsAccountId(actor),
      verifiedByEmail: actor.email.toLowerCase(),
      verifiedByName: actor.name,
      verifiedAt: new Date().toISOString(),
      resolutionStatus: hasDiscrepancy ? "Pending" : "Resolved",
    }

    void v51ContractApis.recordRentalVenueReceipt(payload.eventId, payload.rentalId, rental.venueReceipt)
    return { ok: true }
  }, {
    policy: {
      action: "rental:manage",
      allowedRoles: ["Ground Crew"],
      expectedOwnerAccountId: resolveOpsAccountId(actor) ?? null,
      unauthorizedMessage: "You no longer have permission to record rental receipts.",
    },
  })
}

/**
 * D08 & Scenario 5, 6, 7, 8 — Direct-to-Venue Rental Supplier Return Verification:
 * After the event, the current Team Lead verifies the items handed back to the supplier
 * and records any missing or damaged items. Any discrepancy blocks event closeout until resolved.
 */
export async function recordDirectVenueRentalReturn(
  actor: OpsActor,
  payload: {
    eventId: string
    rentalId: string
    handedBackQty: number
    missingQty: number
    damagedQty: number
    discrepancyNotes: string
    photoUrl?: string
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (
    !Number.isInteger(payload.handedBackQty) ||
    payload.handedBackQty < 0 ||
    !Number.isInteger(payload.missingQty) ||
    payload.missingQty < 0 ||
    !Number.isInteger(payload.damagedQty) ||
    payload.damagedQty < 0
  ) {
    return {
      ok: false,
      error: "Handed-back, missing, and damaged rental quantities must be nonnegative whole numbers.",
    }
  }

  return mutateOperationsStoreCoordinated((draft) => {
    const order = draft.orderRequests.find((o) => o.eventId === payload.eventId)
    if (!order) return { ok: false, error: "Event Order Request not found." }
    if (order.warehouseClosed) {
      return {
        ok: false,
        error: "Cannot modify rental return confirmation after Warehouse event accountability is closed.",
      }
    }

    if (!matchesAccountRef({ accountId: order.teamLeadAccountId, email: order.teamLeadEmail }, actor)) {
      return {
        ok: false,
        error: `Only the currently designated Team Lead (${order.teamLeadName || "Unassigned"}) can submit rental supplier return confirmations.`,
      }
    }

    const rental = order.rentals.find((r) => r.id === payload.rentalId)
    if (!rental) return { ok: false, error: "Rental record not found." }
    if (rental.supplierReturn?.resolutionStatus === "Resolved") {
      return {
        ok: false,
        error: "Supplier return discrepancy has already been resolved by Warehouse and cannot be overwritten.",
      }
    }

    const baselineQty = rental.venueReceipt?.deliveredQty ?? rental.ApprovedRequestedQty
    if (payload.handedBackQty > baselineQty) {
      return {
        ok: false,
        error: `Handed-back quantity (${payload.handedBackQty}) cannot exceed the delivered baseline (${baselineQty}).`,
      }
    }
    if (payload.damagedQty > payload.handedBackQty) {
      return {
        ok: false,
        error: `Damaged quantity (${payload.damagedQty}) cannot exceed handed-back quantity (${payload.handedBackQty}); damaged units returned to the supplier are included in Handed Back Qty.`,
      }
    }
    if (payload.handedBackQty + payload.missingQty !== baselineQty) {
      return {
        ok: false,
        error: `Handed-back quantity (${payload.handedBackQty}) plus missing quantity (${payload.missingQty}) must equal the delivered baseline (${baselineQty}).`,
      }
    }

    const hasDiscrepancy =
      payload.missingQty > 0 ||
      payload.damagedQty > 0 ||
      payload.handedBackQty < baselineQty ||
      Boolean(payload.discrepancyNotes.trim())

    if (hasDiscrepancy && !payload.discrepancyNotes.trim()) {
      return {
        ok: false,
        error: "Describe the missing or damaged rental items handed back to the supplier.",
      }
    }

    rental.supplierReturn = {
      handedBackQty: payload.handedBackQty,
      missingQty: payload.missingQty,
      damagedQty: payload.damagedQty,
      hasDiscrepancy,
      discrepancyNotes:
        payload.discrepancyNotes.trim() ||
        "All supplier rental items handed back complete and undamaged.",
      photoUrl: payload.photoUrl?.trim(),
      verifiedByAccountId: resolveOpsAccountId(actor),
      verifiedByEmail: actor.email.toLowerCase(),
      verifiedByName: actor.name,
      verifiedAt: new Date().toISOString(),
      resolutionStatus: hasDiscrepancy ? "Pending" : "Not Applicable",
    }

    void v51ContractApis.recordRentalSupplierReturn(payload.eventId, payload.rentalId, rental.supplierReturn)
    return { ok: true }
  }, {
    policy: {
      action: "rental:manage",
      allowedRoles: ["Ground Crew"],
      expectedOwnerAccountId: resolveOpsAccountId(actor) ?? null,
      unauthorizedMessage: "You no longer have permission to record rental returns.",
    },
  })
}
