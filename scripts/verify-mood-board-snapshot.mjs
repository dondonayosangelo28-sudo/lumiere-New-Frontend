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

const { readOperationsStore, mutateOperationsStore, OPERATIONS_STORAGE_KEY } =
  await import("../src/operations/store.ts")
const { resolveApprovedOrderMoodBoardBrief, EVENT_MANAGER_STORAGE_PREFIX } = await import(
  "../src/features/warehouse/modules/order-mood-board.ts"
)

readOperationsStore()

const EVENT_ID = "evt-rev-mismatch"
const ORDER_PAGES = [
  { title: "Order Page A", background: "#f5efe6" },
  { title: "Order Page B", background: "#ebe3d5" },
]
const ORDER_PINS = [
  {
    id: "pin-swatch",
    title: "Swatch",
    kind: "sticky",
    text: "Swatch",
    fill: "#c8b6ff",
    color: "#1e1b4b",
    fontFamily: "Georgia, serif",
    fontSize: 14,
    lineHeight: 1.2,
    letterSpacing: 40,
    align: "center",
    page: 0,
    x: 62,
    y: 65,
    width: 72,
    height: 96,
    rotation: 0,
  },
  {
    id: "pin-img",
    title: "Hero Stage",
    kind: "image",
    image: "/event-manager-images/garden.jpg",
    page: 1,
    x: 5,
    y: 10,
    width: 420,
    height: 260,
    rotation: 0,
  },
]

// Seed Event Manager localStorage with a DIFFERENT revision of the same pitch
localStorage.setItem(
  `${EVENT_MANAGER_STORAGE_PREFIX}eventmanager@demo.com`,
  JSON.stringify([
    {
      project: {
        id: EVENT_ID,
        status: "approved",
        brief: {
          id: EVENT_ID,
          title: "Revision Mismatch Event",
          theme: "Botanical",
          notes: "Newer pitch notes",
          boardPages: [
            { title: "EM Page 1 (Newer)", background: "#111111" },
            { title: "EM Page 2 (Newer)", background: "#222222" },
          ],
          pins: [
            {
              id: "pin-em-only",
              title: "Pitch Swatch",
              kind: "sticky",
              text: "Pitch",
              fill: "#ff0000",
              color: "#ffffff",
              fontSize: 28,
              page: 0,
              x: 10,
              y: 10,
              width: 120,
              height: 120,
              rotation: 0,
            },
          ],
        },
      },
    },
  ]),
)

// Save the older approved snapshot on the Warehouse order
mutateOperationsStore((draft) => {
  draft.orderRequests.unshift({
    ...draft.orderRequests[0],
    id: "ORD-REV-MISMATCH",
    eventId: EVENT_ID,
    projectId: EVENT_ID,
    moodBoardId: `pitch:${EVENT_ID}`,
    eventTitle: "Revision Mismatch Event",
    revisionAtApproval: 1,
    moodBoardPages: ORDER_PAGES,
    moodBoardPins: ORDER_PINS,
  })
  // Intentionally empty board on an approved order
  draft.orderRequests.unshift({
    ...draft.orderRequests[0],
    id: "ORD-EMPTY-BOARD",
    eventId: "evt-empty-board",
    projectId: "evt-empty-board",
    moodBoardId: "pitch:evt-empty-board",
    eventTitle: "Empty Board Event",
    moodBoardPages: [{ title: "Blank Page", background: "#ffffff" }],
    moodBoardPins: [],
  })
  // Legacy order missing moodBoardPins and moodBoardPages -> falls back to approved EM pitch
  const legacyOrder = {
    ...draft.orderRequests[0],
    id: "ORD-LEGACY-NO-BOARD",
    eventId: EVENT_ID,
    projectId: EVENT_ID,
    moodBoardId: `pitch:${EVENT_ID}`,
    eventTitle: "Legacy Order",
  }
  delete legacyOrder.moodBoardPins
  delete legacyOrder.moodBoardPages
  draft.orderRequests.unshift(legacyOrder)
})

// Simulate reload by parsing from localStorage directly
const reloaded = JSON.parse(localStorage.getItem(OPERATIONS_STORAGE_KEY))

const mismatchOrder = reloaded.orderRequests.find((o) => o.id === "ORD-REV-MISMATCH")
const resolvedMismatch = resolveApprovedOrderMoodBoardBrief(mismatchOrder)
assert.ok(resolvedMismatch, "Order with saved snapshot resolves")
assert.deepEqual(resolvedMismatch.boardPages, ORDER_PAGES, "Order page order/backgrounds preserved")
assert.equal(resolvedMismatch.pins.length, 2, "Uses order's 2 pins, not EM pitch's 1 pin")
assert.equal(resolvedMismatch.pins[0].fill, "#c8b6ff", "Order swatch fill preserved")
assert.equal(resolvedMismatch.pins[0].color, "#1e1b4b", "Order swatch text color preserved")
assert.equal(resolvedMismatch.pins[0].fontFamily, "Georgia, serif", "Order fontFamily preserved")
assert.equal(resolvedMismatch.pins[0].fontSize, 14, "Order fontSize preserved")
assert.equal(resolvedMismatch.pins[0].letterSpacing, 40, "Order letterSpacing preserved")
assert.equal(resolvedMismatch.pins[1].width, 420, "Order image width preserved")
assert.equal(resolvedMismatch.pins[1].height, 260, "Order image height preserved")
assert.equal(resolvedMismatch.pins[1].page, 1, "Order pin page index preserved")

// Intentionally empty board is valid (does not return null or fall back to EM pitch)
const emptyOrder = reloaded.orderRequests.find((o) => o.id === "ORD-EMPTY-BOARD")
const resolvedEmpty = resolveApprovedOrderMoodBoardBrief(emptyOrder)
assert.ok(resolvedEmpty, "Intentionally empty board is treated as valid")
assert.deepEqual(resolvedEmpty.pins, [])
assert.deepEqual(resolvedEmpty.boardPages, [{ title: "Blank Page", background: "#ffffff" }])

// Legacy order missing board data falls back to matching approved EM pitch
const legacyOrder = reloaded.orderRequests.find((o) => o.id === "ORD-LEGACY-NO-BOARD")
const resolvedLegacy = resolveApprovedOrderMoodBoardBrief(legacyOrder)
assert.ok(resolvedLegacy, "Legacy order falls back to approved EM pitch")
assert.equal(resolvedLegacy.pins[0].id, "pin-em-only")
assert.equal(resolvedLegacy.boardPages?.[0].title, "EM Page 1 (Newer)")

// Malformed storage entry in preferred/earlier key is skipped so valid matching pitch still loads
localStorage.setItem(`${EVENT_MANAGER_STORAGE_PREFIX}broken@demo.com`, "{not-valid-json")
const resolvedAfterMalformed = resolveApprovedOrderMoodBoardBrief({
  ...legacyOrder,
  approvedByEmail: "broken@demo.com",
})
assert.ok(resolvedAfterMalformed, "Malformed storage entry should be skipped")
assert.equal(resolvedAfterMalformed.pins[0].id, "pin-em-only")

console.log("PASS: verify-mood-board-snapshot")
