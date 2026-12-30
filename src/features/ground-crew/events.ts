import { qualityInspectionEnabled } from "../../operations/quality-inspection"
import { shortDate, addDays } from "./schedule-dates"
import type { CrewReport } from "./reported-items"
import type { StageRecord } from "./stage-record"

export type Stage = "loading" | "arrival" | "pullout"
export type EventData = {
  id: string
  roleLabel: string
  days: string[]
  name: string
  type: string
  date: string
  dateKey: string
  dispatchDate: string
  productionKey: string
  time: string
  call: string
  venue: string
  venueName: string
  progress: number
  status: string
  color: string
  production: boolean
  productionApproved: boolean
  onsite: boolean
}

export const onsiteStages: Stage[] = ["loading", "arrival", "pullout"]
export const stageNames: Record<Stage, string> = {
  loading: "Dispatch Loading",
  arrival: "Venue Arrival",
  pullout: "Post-Event Pull-Out",
}
export function stageChecklist(_stage: Stage, assetNames: string[]) {
  return assetNames
}

export type StageState = {
  records: Partial<Record<Stage, StageRecord>>
  checked: Record<Stage, string[]>
  proof: Record<"arrival" | "pullout", File[]>
  reports: CrewReport[]
  dispatchConfirmedAt: Date | null
}

export function stageCheckedItems(
  stage: Stage,
  assetNames: string[],
  state: Pick<StageState, "checked" | "reports">,
) {
  const items = stageChecklist(stage, assetNames)
  const checkedItems = new Set(
    state.checked[stage].filter((item) => items.includes(item)),
  )
  if (stage !== "loading") {
    for (const report of state.reports) {
      if (report.stage === stage && items.includes(report.item))
        checkedItems.add(report.item)
    }
  }
  return items.filter((item) => checkedItems.has(item))
}

export const emptyStageState: StageState = {
  records: {},
  checked: { loading: [], arrival: [], pullout: [] },
  proof: { arrival: [], pullout: [] },
  reports: [],
  dispatchConfirmedAt: null,
}

export type AttendanceGroup = "Production" | "Onsite"
type AttendanceWindowState = {
  open: boolean
  text: string
  startKey: string
  endKey: string
}

export function attendanceWindowState(
  event: Pick<EventData, "dateKey" | "dispatchDate" | "productionKey" | "production" | "productionApproved">,
  dateKey: string,
  group: AttendanceGroup,
  hasSubmission: boolean,
): AttendanceWindowState {
  const startKey =
    group === "Production" ? event.productionKey : event.dispatchDate
  const endKey =
    event.dispatchDate && event.dateKey
      ? group === "Production"
        ? addDays(event.dispatchDate, -1)
        : event.dateKey
      : ""
  if (!startKey || !endKey || !dateKey)
    return { open: false, text: "Not taken", startKey, endKey }
  const requiresApproval = group === "Production" || event.production
  const closedByApproval = group === "Production" && event.productionApproved
  const blockedByApproval =
    group === "Onsite" && requiresApproval && !event.productionApproved
  const withinDates = dateKey >= startKey && dateKey <= endKey
  const open = (qualityInspectionEnabled || withinDates) && !closedByApproval && !blockedByApproval
  const closed = closedByApproval || (!qualityInspectionEnabled && dateKey > endKey)

  if (open) return { open: true, text: "Open", startKey, endKey }
  if (!qualityInspectionEnabled && !closed && dateKey < startKey)
    return {
      open: false,
      text: `Opens ${shortDate(startKey)}`,
      startKey,
      endKey,
    }
  if (!closed && blockedByApproval)
    return {
      open: false,
      text: "Opens after the warehouse approves production",
      startKey,
      endKey,
    }
  return {
    open: false,
    text: hasSubmission ? "Submitted" : "Not taken",
    startKey,
    endKey,
  }
}

export function onsiteLockReason(
  event: Pick<EventData, "dateKey" | "dispatchDate" | "production" | "onsite" | "productionApproved">,
  todayKey: string,
  stage: Stage,
  state: StageState,
) {
  const dispatchKey = event.dispatchDate
  if (!todayKey || !dispatchKey) return "Starts soon"
  if (!qualityInspectionEnabled && todayKey < dispatchKey) return `Starts ${shortDate(dispatchKey)}`
  if (event.production && event.onsite && !event.productionApproved)
    return "Opens after the warehouse approves production"
  const stageIndex = onsiteStages.indexOf(stage)
  const previousStage = onsiteStages[stageIndex - 1]
  if (previousStage && state.records[previousStage]?.completed !== true)
    return `Opens after ${stageNames[previousStage]} is completed`
  if (stage === "arrival" && !state.dispatchConfirmedAt)
    return "Waiting for the Event Lead to confirm truck departure"
  return null
}
