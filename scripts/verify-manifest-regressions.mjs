import assert from "node:assert/strict"
import { registerHooks } from "node:module"

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (error) {
      if (specifier.startsWith(".")) {
        try {
          return next(`${specifier}.ts`, context)
        } catch {}
        try {
          return next(`${specifier}.tsx`, context)
        } catch {}
      }
      throw error
    }
  },
})

const memoryStore = new Map()
const localStorageMock = {
  getItem: (k) => memoryStore.get(k) ?? null,
  setItem: (k, v) => memoryStore.set(k, String(v)),
  removeItem: (k) => memoryStore.delete(k),
  clear: () => memoryStore.clear(),
}
const sessionStorageMock = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  clear: () => {},
}
class MockWindow extends EventTarget {
  constructor() {
    super()
    this.localStorage = localStorageMock
    this.sessionStorage = sessionStorageMock
    this.location = { pathname: "/", search: "", hash: "" }
  }
}
globalThis.window = new MockWindow()
globalThis.localStorage = localStorageMock
globalThis.sessionStorage = sessionStorageMock
globalThis.CustomEvent = CustomEvent

const ops = await import("../src/operations/store.ts")

const emActor = { name: "Elena Manager", email: "eventmanager@demo.com" }
const whActor = { name: "Warehouse Lead", email: "warehouseops@demo.com", role: "Warehouse Operations Manager" }
const crewLeadActor = { name: "Onsite Lead", email: "crew5@demo.com", role: "Ground Crew" }

function resetWithStock(assetA, stockA, assetB, stockB) {
  memoryStore.clear()
  const base = ops.readOperationsStore()
  const clone = structuredClone(base)
  for (const [assetId, avail] of [
    [assetA, stockA],
    [assetB, stockB],
  ]) {
    const inv = clone.inventory.find((i) => i.assetId === assetId)
    assert.ok(inv, `Missing inventory item ${assetId}`)
    inv.totalStock = inv.allocatedStock + avail
    inv.availableStock = avail
  }
  ops.writeOperationsStore(clone)
  return ops.readOperationsStore()
}

let seed = ops.readOperationsStore()
const assetA = seed.inventory[0].assetId
const assetB = seed.inventory[1].assetId

// 1. Normal flow: 8 of 12 units released at approval, remaining 4 arrive before departure
{
  resetWithStock(assetA, 8, assetB, 10)
  const proj = {
    id: "evt-reg-normal",
    revision: 1,
    status: "Approved",
    approvalNote: "Normal flow",
    approvedAt: "2026-12-17T01:00:00.000Z",
    brief: {
      title: "Normal Replenishment Event",
      client: "Client",
      venue: "Makati Hall",
      start: "2026-12-20T14:00",
      end: "2026-12-20T22:00",
      theme: "Gala",
      pax: 100,
      requirements: [{ assetId: assetA, quantity: 12 }],
      customItems: [],
      rentals: [],
    },
  }

  const order = ops.publishApprovedEventToWarehouse(proj, emActor)
  assert.equal(order.manifestPrepared, true)
  let state = ops.readOperationsStore()
  let line = ops.getEventManifestLines(state, proj.id).find((l) => l.sourceId === assetA)
  assert.equal(line.plannedQty, 8)
  assert.equal(line.missingQty, 4)

  const def = state.deficitQueue.find((d) => d.eventId === proj.id && d.assetId === assetA)
  assert.ok(def && def.shortageQty === 4)

  const acq = ops.createAcquisitionOrder({
    assetId: assetA,
    quantity: 4,
    supplierName: "Partner Co",
    eventId: proj.id,
    deficitId: def.id,
    receiveImmediately: false,
  })
  assert.equal(acq.ok, true)
  assert.equal(
    ops.receiveAcquisitionOrder(acq.order.id, { receiveQty: 4, actorName: whActor.name }).ok,
    true,
  )

  state = ops.readOperationsStore()
  line = ops.getEventManifestLines(state, proj.id).find((l) => l.sourceId === assetA)
  const updatedDef = state.deficitQueue.find((d) => d.id === def.id)
  assert.equal(line.plannedQty, 12)
  assert.equal(line.missingQty, 0)
  assert.equal(updatedDef.status, "Fulfilled")
  console.log("1. PASS: 8/12 released on approval -> remaining 4 arrive before departure -> 12/12 ready")
}

// 2. Receipt after event departure (outboundDeparture recorded): existing order receipt + immediate receipt
{
  resetWithStock(assetA, 8, assetB, 10)
  const proj = {
    id: "evt-reg-departed",
    revision: 1,
    status: "Approved",
    approvalNote: "Departed test",
    approvedAt: "2026-12-17T01:00:00.000Z",
    brief: {
      title: "Departed Event",
      client: "Client",
      venue: "Hall",
      start: "2026-12-20T14:00",
      end: "2026-12-20T22:00",
      theme: "Gala",
      pax: 80,
      requirements: [{ assetId: assetA, quantity: 12 }],
      customItems: [],
      rentals: [],
    },
  }
  ops.publishApprovedEventToWarehouse(proj, emActor)
  assert.equal(ops.addCrewToEventRoster(whActor, { eventId: proj.id, crewEmail: crewLeadActor.email, crewName: crewLeadActor.name }).ok, true)
  assert.equal(ops.designateEventTeamLead(whActor, { eventId: proj.id, newLeadEmail: crewLeadActor.email, newLeadName: crewLeadActor.name, reason: "Lead" }).ok, true)

  let state = ops.readOperationsStore()
  const def = state.deficitQueue.find((d) => d.eventId === proj.id && d.assetId === assetA)
  const existingAcq = ops.createAcquisitionOrder({
    assetId: assetA,
    quantity: 4,
    supplierName: "Partner Co",
    eventId: proj.id,
    deficitId: def.id,
    receiveImmediately: false,
  })
  assert.equal(existingAcq.ok, true)

  // Depart event with the 8 allocated units
  assert.equal(ops.updateManifestLoadedQuantity(proj.id, assetA, 8).ok, true)
  assert.equal(ops.submitFinalLoadingChecklist(crewLeadActor, proj.id, "Departing with 8").ok, true)
  assert.equal(ops.confirmOutboundDeparture(crewLeadActor, proj.id, { vehiclePlate: "AAA-111", driverName: "Driver", notes: "Left WH" }).ok, true)

  const invBefore = ops.readOperationsStore().inventory.find((i) => i.assetId === assetA)
  const availBefore = invBefore.availableStock
  const allocBefore = invBefore.allocatedStock

  // Receipt of existing order AFTER departure
  const recExisting = ops.receiveAcquisitionOrder(existingAcq.order.id, { receiveQty: 4, actorName: whActor.name })
  assert.equal(recExisting.ok, true)

  state = ops.readOperationsStore()
  let ord = state.orderRequests.find((o) => o.eventId === proj.id)
  let sl = ord.stockLines.find((s) => s.assetId === assetA)
  let defAfter = state.deficitQueue.find((d) => d.id === def.id)
  let invAfter = state.inventory.find((i) => i.assetId === assetA)
  assert.equal(sl.allocatedQty, 8, "Departed event allocation must not change on late receipt")
  assert.equal(sl.releasedForLoadQty, 8)
  assert.equal(sl.deficitQty, 4, "Departed event shortage must not be cleared on late receipt")
  assert.notEqual(defAfter.status, "Fulfilled", "Late receipt must not mark departed shortage Fulfilled")
  assert.equal(invAfter.allocatedStock, allocBefore)
  assert.equal(invAfter.availableStock, availBefore + 4, "Unallocated units stay available in inventory")

  // Immediate receipt AFTER departure
  const recImmediate = ops.createAcquisitionOrder({
    assetId: assetA,
    quantity: 2,
    supplierName: "Urgent Co",
    eventId: proj.id,
    deficitId: def.id,
    receiveImmediately: true,
  })
  assert.equal(recImmediate.ok, true)
  state = ops.readOperationsStore()
  ord = state.orderRequests.find((o) => o.eventId === proj.id)
  sl = ord.stockLines.find((s) => s.assetId === assetA)
  defAfter = state.deficitQueue.find((d) => d.id === def.id)
  invAfter = state.inventory.find((i) => i.assetId === assetA)
  assert.equal(sl.allocatedQty, 8)
  assert.equal(sl.deficitQty, 4)
  assert.notEqual(defAfter.status, "Fulfilled")
  assert.equal(invAfter.availableStock, availBefore + 6)
  console.log("2. PASS: Late receipt (existing + immediate) after event departure protects allocation/deficit & stocks available inventory")
}

// 3. Receipt after a single dispatch batch departs
{
  resetWithStock(assetA, 8, assetB, 10)
  const proj = {
    id: "evt-reg-batch-departed",
    revision: 1,
    status: "Approved",
    approvalNote: "Batch departed test",
    approvedAt: "2026-12-17T01:00:00.000Z",
    brief: {
      title: "Batch Departed Event",
      client: "Client",
      venue: "Hall",
      start: "2026-12-20T14:00",
      end: "2026-12-20T22:00",
      theme: "Gala",
      pax: 80,
      requirements: [{ assetId: assetA, quantity: 12 }],
      customItems: [],
      rentals: [],
    },
  }
  ops.publishApprovedEventToWarehouse(proj, emActor)
  assert.equal(ops.addCrewToEventRoster(whActor, { eventId: proj.id, crewEmail: crewLeadActor.email, crewName: crewLeadActor.name }).ok, true)
  assert.equal(ops.designateEventTeamLead(whActor, { eventId: proj.id, newLeadEmail: crewLeadActor.email, newLeadName: crewLeadActor.name, reason: "Lead" }).ok, true)
  let state = ops.readOperationsStore()
  const def = state.deficitQueue.find((d) => d.eventId === proj.id && d.assetId === assetA)
  const manifest = ops.getEventManifestLines(state, proj.id)
  const batchRes = ops.createDispatchBatch(whActor, {
    eventId: proj.id,
    direction: "outbound",
    vehicleType: "L300",
    plateNumber: "BBB-222",
    driverName: "Driver 2",
    items: [{ manifestLineId: manifest[0].lineId, qty: 8 }],
  })
  assert.equal(batchRes.ok, true, batchRes.error)
  assert.equal(ops.updateManifestLoadedQuantity(proj.id, assetA, 8).ok, true)
  const loadedRes = ops.advanceDispatchBatchStage(whActor, { eventId: proj.id, batchId: batchRes.batch.id, nextStage: "Loaded" })
  assert.equal(loadedRes.ok, true, loadedRes.error)
  const transitRes = ops.advanceDispatchBatchStage(whActor, { eventId: proj.id, batchId: batchRes.batch.id, nextStage: "Outbound in transit" })
  assert.equal(transitRes.ok, true, transitRes.error)

  const invBefore = ops.readOperationsStore().inventory.find((i) => i.assetId === assetA)
  const recBatchLate = ops.createAcquisitionOrder({
    assetId: assetA,
    quantity: 4,
    supplierName: "Partner Co",
    eventId: proj.id,
    deficitId: def.id,
    receiveImmediately: true,
  })
  assert.equal(recBatchLate.ok, true)

  state = ops.readOperationsStore()
  const ord = state.orderRequests.find((o) => o.eventId === proj.id)
  const sl = ord.stockLines.find((s) => s.assetId === assetA)
  const defAfter = state.deficitQueue.find((d) => d.id === def.id)
  const invAfter = state.inventory.find((i) => i.assetId === assetA)
  assert.equal(sl.allocatedQty, 8, "Single departed batch protects allocation")
  assert.equal(sl.deficitQty, 4)
  assert.notEqual(defAfter.status, "Fulfilled")
  assert.equal(invAfter.availableStock, invBefore.availableStock + 4)
  console.log("3. PASS: Receipt after a single batch departs leaves event allocation/shortage intact")
}

// 4. Removal of unloaded item from signed checklist, attempted removal of loaded item, and unchanged retry
{
  resetWithStock(assetA, 10, assetB, 10)
  const proj = {
    id: "evt-reg-approval-edits",
    revision: 1,
    status: "Approved",
    approvalNote: "Approval edit test",
    approvedAt: "2026-12-17T01:00:00.000Z",
    brief: {
      title: "Approval Checklist Sync",
      client: "Client",
      venue: "Hall",
      start: "2026-12-20T14:00",
      end: "2026-12-20T22:00",
      theme: "Classic",
      pax: 60,
      requirements: [
        { assetId: assetA, quantity: 5 },
        { assetId: assetB, quantity: 4 },
      ],
      customItems: [],
      rentals: [],
    },
  }
  ops.publishApprovedEventToWarehouse(proj, emActor)
  assert.equal(ops.addCrewToEventRoster(whActor, { eventId: proj.id, crewEmail: crewLeadActor.email, crewName: crewLeadActor.name }).ok, true)
  assert.equal(ops.designateEventTeamLead(whActor, { eventId: proj.id, newLeadEmail: crewLeadActor.email, newLeadName: crewLeadActor.name, reason: "Lead" }).ok, true)

  // Sign checklist when both items loaded
  assert.equal(ops.updateManifestLoadedQuantity(proj.id, assetA, 5).ok, true)
  assert.equal(ops.updateManifestLoadedQuantity(proj.id, assetB, 4).ok, true)
  assert.equal(ops.submitFinalLoadingChecklist(crewLeadActor, proj.id, "Signed initial load").ok, true)

  // 4a. Unchanged approval retry preserves sign-off & reservations
  const invABeforeRetry = ops.readOperationsStore().inventory.find((i) => i.assetId === assetA).allocatedStock
  ops.publishApprovedEventToWarehouse(proj, emActor)
  let state = ops.readOperationsStore()
  assert.ok(state.orderRequests.find((o) => o.eventId === proj.id).loadingChecklist, "Unchanged retry preserves loading sign-off")
  assert.equal(state.inventory.find((i) => i.assetId === assetA).allocatedStock, invABeforeRetry)

  // 4b. Attempted removal of loaded item (assetB has loadedQty=4) stops update & leaves inventory/manifest untouched
  const beforeBlocked = structuredClone(state)
  assert.throws(
    () =>
      ops.publishApprovedEventToWarehouse(
        {
          ...proj,
          revision: 2,
          brief: { ...proj.brief, requirements: [{ assetId: assetA, quantity: 5 }] },
        },
        emActor,
      ),
    /physical loading count/i,
    "Removing loaded item must throw reconciliation message",
  )
  state = ops.readOperationsStore()
  assert.deepEqual(
    state.orderRequests.find((o) => o.eventId === proj.id).stockLines,
    beforeBlocked.orderRequests.find((o) => o.eventId === proj.id).stockLines,
    "Blocked removal preserves manifest lines",
  )
  assert.equal(
    state.inventory.find((i) => i.assetId === assetB).allocatedStock,
    beforeBlocked.inventory.find((i) => i.assetId === assetB).allocatedStock,
    "Blocked removal preserves inventory reservations",
  )
  assert.ok(
    state.orderRequests.find((o) => o.eventId === proj.id).loadingChecklist,
    "Blocked removal preserves existing loadingChecklist",
  )

  // 4c. Zero out assetB loadedQty (reconciled), keep assetA loadedQty=5, then remove unloaded assetB
  assert.equal(ops.updateManifestLoadedQuantity(proj.id, assetB, 0).ok, true)
  assert.equal(ops.updateManifestLoadedQuantity(proj.id, assetA, 5).ok, true)
  // Re-sign checklist
  assert.equal(ops.updateManifestLoadedQuantity(proj.id, assetB, 0).ok, true)
  // Sign only when loaded == planned if needed; set loadingChecklist directly via store or test removal after signing:
  const signedPrep = ops.readOperationsStore()
  const signedClone = structuredClone(signedPrep)
  signedClone.orderRequests.find((o) => o.eventId === proj.id).loadingChecklist = {
    submittedByEmail: crewLeadActor.email,
    submittedByName: crewLeadActor.name,
    submittedAt: "2026-12-17T02:00:00.000Z",
    notes: "Signed before removing unloaded item",
  }
  ops.writeOperationsStore(signedClone)

  ops.publishApprovedEventToWarehouse(
    {
      ...proj,
      revision: 3,
      brief: { ...proj.brief, requirements: [{ assetId: assetA, quantity: 5 }] },
    },
    emActor,
  )
  state = ops.readOperationsStore()
  const afterRemoveOrd = state.orderRequests.find((o) => o.eventId === proj.id)
  assert.equal(afterRemoveOrd.stockLines.length, 1, "Unloaded item removed from manifest")
  assert.equal(afterRemoveOrd.stockLines[0].assetId, assetA)
  assert.equal(afterRemoveOrd.stockLines[0].loadedQty, 5, "Retained item preserves recorded loadedQty")
  assert.equal(afterRemoveOrd.loadingChecklist, undefined, "Removing manifest item clears prior loading sign-off")
  console.log("4. PASS: Unchanged retry preserves sign-off; loaded removal blocks cleanly; unloaded removal clears sign-off while preserving retained loadedQty")
}

console.log("✅ All manifest regression tests passed!")
