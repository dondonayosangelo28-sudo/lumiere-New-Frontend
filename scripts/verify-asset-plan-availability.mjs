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
  load(url, context, next) {
    if (url.endsWith("/shared.tsx")) {
      return {
        shortCircuit: true,
        format: "module",
        source: "export const hasEventEnded = () => false;",
      }
    }
    return next(url, context)
  },
})

const memoryStore = new Map()
const localStorageMock = {
  getItem: (k) => memoryStore.get(k) ?? null,
  setItem: (k, v) => memoryStore.set(k, String(v)),
  removeItem: (k) => memoryStore.delete(k),
  clear: () => memoryStore.clear(),
  get length() {
    return memoryStore.size
  },
  key: (i) => Array.from(memoryStore.keys())[i] ?? null,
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

const { readOperationsStore, mutateOperationsStore } = await import(
  "../src/operations/store.ts"
)
const { assets, newBrief } = await import("../src/features/event-manager/model.ts")
const { previewStudio } = await import(
  "../src/features/event-manager/preview-data.ts"
)

readOperationsStore()

const GOTHIC_ID = "evtast-gothic-chandelier"
const EM_USER = {
  email: "eventmanager@demo.com",
  name: "Event Manager",
  role: "Event Manager",
}

// 1. Seed Gothic Chandelier at 20 total, 10 available, with no additional reservations
mutateOperationsStore((draft) => {
  draft.inventory.push({
    assetId: GOTHIC_ID,
    assetCode: "AST-9001",
    name: "Gothic Chandelier",
    category: "Lighting",
    zone: "Zone L · Lighting",
    unit: "pieces",
    image: "/event-manager-images/cutouts/evtast-0022.webp",
    totalStock: 20,
    availableStock: 10,
    allocatedStock: 10,
    dispatchedStock: 0,
    damagedCount: 0,
    missingCount: 0,
    reorderThreshold: 4,
  })
})

const catalogGothic = assets.find((a) => a.id === GOTHIC_ID)
assert.ok(catalogGothic, "Gothic Chandelier synced into catalog")
assert.equal(catalogGothic.stock, 10, "In-stock label uses availableStock (10), not totalStock (20)")

const baseBrief = {
  ...newBrief("Botanical"),
  title: "Gothic Test",
  start: "2027-03-10T18:00",
  end: "2027-03-10T23:00",
  requirements: [{ assetId: GOTHIC_ID, quantity: 10 }],
}

const avail10 = await previewStudio(EM_USER, {
  action: "availability",
  brief: baseBrief,
})
assert.deepEqual(avail10, [
  { assetId: GOTHIC_ID, available: 10, requested: 10, deficit: 0 },
])

const avail12 = await previewStudio(EM_USER, {
  action: "availability",
  brief: {
    ...baseBrief,
    requirements: [{ assetId: GOTHIC_ID, quantity: 12 }],
  },
})
assert.deepEqual(avail12, [
  { assetId: GOTHIC_ID, available: 10, requested: 12, deficit: 2 },
])

// 2. Regression: overlapping approved pitch whose 10-unit allocation is already deducted by Warehouse
const OVERLAP_ID = "evt-gothic-allocated"
localStorage.setItem(
  `lumiere-event-manager-preview-v1:${EM_USER.email}`,
  JSON.stringify([
    {
      project: {
        id: OVERLAP_ID,
        status: "approved",
        revision: 1,
        brief: {
          ...newBrief("Botanical"),
          title: "Already Allocated Event",
          start: "2027-03-10T14:00",
          end: "2027-03-10T22:00",
          requirements: [{ assetId: GOTHIC_ID, quantity: 10 }],
        },
      },
      audit: [],
    },
  ]),
)

mutateOperationsStore((draft) => {
  draft.orderRequests.unshift({
    ...draft.orderRequests[0],
    id: "ORD-GOTHIC-ALLOC",
    eventId: OVERLAP_ID,
    projectId: OVERLAP_ID,
    eventTitle: "Already Allocated Event",
    stockLines: [
      {
        assetId: GOTHIC_ID,
        assetCode: "AST-9001",
        name: "Gothic Chandelier",
        category: "Lighting",
        image: "/event-manager-images/cutouts/evtast-0022.webp",
        unit: "pieces",
        approvedRequestedQty: 10,
        allocatedQty: 10,
        deficitQty: 0,
        releasedForLoadQty: 0,
        loadedQty: 0,
        loadingVerified: false,
        returnedQty: 0,
      },
    ],
  })
})

const availWithDeductedOverlap = await previewStudio(EM_USER, {
  action: "availability",
  brief: baseBrief,
})
assert.deepEqual(
  availWithDeductedOverlap,
  [{ assetId: GOTHIC_ID, available: 10, requested: 10, deficit: 0 }],
  "Already-deducted Warehouse allocation must not be double-subtracted from availableStock",
)

// Editing the existing pitch itself also counts each reservation only once
const availEditingExisting = await previewStudio(EM_USER, {
  action: "availability",
  id: OVERLAP_ID,
  brief: baseBrief,
})
assert.deepEqual(availEditingExisting, [
  { assetId: GOTHIC_ID, available: 10, requested: 10, deficit: 0 },
])

console.log("PASS: verify-asset-plan-availability")
