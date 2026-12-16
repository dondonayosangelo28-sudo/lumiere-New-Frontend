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
  getItem: (key) => memoryStore.get(key) ?? null,
  setItem: (key, val) => {
    memoryStore.set(key, String(val))
  },
  removeItem: (key) => memoryStore.delete(key),
  clear: () => memoryStore.clear(),
}
const sessionStorageMock = {
  getItem: (key) => memoryStore.get(`s:${key}`) ?? null,
  setItem: (key, val) => memoryStore.set(`s:${key}`, String(val)),
  removeItem: (key) => memoryStore.delete(`s:${key}`),
  clear: () => {},
}

class MockWindow extends EventTarget {
  constructor() {
    super()
    this.localStorage = localStorageMock
    this.sessionStorage = sessionStorageMock
  }
}

const mockWin = new MockWindow()
globalThis.window = mockWin
globalThis.localStorage = localStorageMock
globalThis.sessionStorage = sessionStorageMock
globalThis.CustomEvent = CustomEvent

const store = await import("../src/operations/store.ts")

const { buildWorkspace } = await import(
  "../src/features/ground-crew/workspace.ts"
)
const state = store.readOperationsStore()
const labels = [
  "Unassigned Ground Crew",
  "Production Crew",
  "Onsite Crew",
  "Production Crew + Onsite Crew",
  "Production Team Lead + Onsite Crew",
  "Onsite Event Lead",
  "Production Team Lead + Onsite Event Lead",
  "Production Crew + Onsite Event Lead",
]
for (const [i, label] of labels.entries()) {
  const email = "crew" + (i || "") + "@demo.com"
  const data = buildWorkspace(state, email)
  console.log(email, data.capabilitySummary.label)
  assert.equal(data.capabilitySummary.label, label)
  if (i === 0) assert.equal(data.entries.length, 0)
  for (const e of data.entries) {
    assert.ok(data.notifications.some((n) => n.eventId === e.event.id))
    if (!e.event.onsite) assert.equal(e.items.length, 0)
    if (!e.event.production) assert.equal(e.assets.length, 0)
    if (e.scope.isOnsiteLead) assert.equal(e.scope.order.teamLeadEmail, email)
  }
}

const manager = {
  name: "Warehouse",
  role: "Warehouse Operations Manager",
  email: "warehouseops@demo.com",
}
const person = (i) => ({
  role: "Ground Crew",
  name: "Crew " + i,
  email: "crew" + i + "@demo.com",
})
const sample = structuredClone(state)
const job = sample.fabricationJobs[0]
const order = sample.orderRequests.find((o) => o.eventId === job.eventId)
const { eventId } = order
// Simulate a fresh plan with no legacy assignments, shifts or attendance records.
Object.assign(order, {
  eventRoster: [],
  eventSchedules: [],
  eventAssignments: [],
  eventContributions: [],
  crewAssignments: [],
  teamLeadEmail: undefined,
})
Object.assign(job, {
  assignments: [],
  schedules: [],
  contributions: [],
  status: "Assigned",
  completedQty: 0,
})
store.writeOperationsStore(sample)
const plan = store.confirmEventCrewPlan(manager, {
  eventId,
  rosterEmails: [1, 2, 3, 4].map((i) => person(i).email),
  onsiteEmails: [person(2).email, person(3).email],
  onsiteLeadEmail: person(2).email,
  startDate: "2026-01-01",
  deadlineDate: "2026-01-02",
  availableProductionDays: 2,
  jobs: [
    {
      jobId: job.id,
      estimatedHoursPerUnitOrSet: 8,
      estimateBasis: "per-unit",
      assignmentMode: "group",
      participantEmails: [1, 3, 4].map((i) => person(i).email),
      productionLeadEmail: person(4).email,
    },
  ],
})
assert.ok(plan.ok, plan.error)
const workspace = (i) =>
  buildWorkspace(store.readOperationsStore(), person(i).email)
const entry = (i) => workspace(i).entries.find((e) => e.event.id === eventId)
assert.equal(entry(1).event.onsite, false)
assert.equal(entry(2).event.production, false)
assert.equal(entry(3).event.onsite, true)
assert.equal(entry(3).event.production, true)
assert.ok(workspace(2).notifications.some((n) => n.eventId === eventId))
assert.ok(entry(2).event.days.includes(order.startDateTime.slice(0, 10)))
assert.ok(entry(4).event.days.includes("2026-01-02"))
const attendance = {
  eventId,
  jobId: job.id,
  workGroup: "Production",
  manilaDate: "2026-01-02",
  entries: [{ crewEmail: person(1).email, crewName: "Crew 1", present: true }],
}
assert.equal(store.saveLeadAttendanceRoster(person(1), attendance).ok, false)
assert.equal(
  store.saveLeadAttendanceRoster(person(4), {
    ...attendance,
    manilaDate: "2026-01-03",
  }).ok,
  false,
)
const submitted = store.saveLeadAttendanceRoster(person(4), attendance)
assert.ok(submitted.ok, submitted.error)
assert.deepEqual(workspace(1).marks["2026-01-02"], ["Present"])
const progress = {
  eventId,
  jobId: job.id,
  manilaDate: "2026-01-02",
  summary: "Ready",
  photoUrls: [],
  cumulativeQty: job.spec.requestedQty,
}
assert.equal(
  store.submitDailyGroupProgressReport(person(1), progress).ok,
  false,
)
const updated = store.submitDailyGroupProgressReport(person(4), progress)
assert.ok(updated.ok, updated.error)
assert.equal(entry(1).assets[0].count, job.spec.requestedQty)
const proof = {
  jobId: job.id,
  summary: "Ready for review",
  completedQty: job.spec.requestedQty,
  photoUrls: [],
}
assert.equal(
  store.submitProductionJobForVerification(person(4), proof).ok,
  false,
)
const result = store.submitProductionJobForVerification(person(4), {
  ...proof,
  photoUrls: ["proof.jpg"],
})
assert.ok(result.ok, result.error)
assert.equal(entry(4).scope.assignedJobs[0].job.status, "Awaiting Verification")
assert.equal(entry(4).assets[0].canUpdate, false)
console.log(
  "Confirmed schedule, permissions, attendance and verification handoffs passed.",
)
