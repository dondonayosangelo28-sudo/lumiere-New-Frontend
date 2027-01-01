import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react"
import {
  AlertTriangle,
  ArrowDownToLine,
  Download,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Clock3,
  Loader2,
  PackageCheck,
  Printer,
  Search,
  Truck,
} from "lucide-react"
import { SelectField, fieldCls } from "../../../components/admin/AdminKit"
import Drawer from "../../../components/overlay/Drawer"
import Modal from "../../../components/overlay/Modal"
import StatCards from "../../../components/dashboard/StatCards"
import DatePicker from "../../../components/ui/DatePicker"
import Dropdown from "../../../components/ui/Dropdown"
import SearchableDropdown from "../../../components/ui/SearchableDropdown"
import Tooltip from "../../../components/ui/Tooltip"
import BoneRegion from "../../../components/ui/BoneRegion"
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  cx,
} from "../../../components/ui/ui"
import {
  MANILA_TIME_ZONE,
  TIMEZONE,
  fmtDateTime,
} from "../../../auth/manilaTime"
import { currentSession as summarySession } from "../../../auth/session"
import {
  notifyMutationResult,
  useNotify,
} from "../warehouse-shared"
import {
  createAcquisitionOrder,
  GENERAL_STOCKROOM_EVENT_ID,
  GENERAL_STOCKROOM_EVENT_TITLE,
  getPendingOrderedQtyForDeficit,
  getVendorSelectOptions,
  parseVendorLeadTimeDays,
  receiveAcquisitionOrder,
  setOperationsNavigationContext,
  useOperationsNavigationContext,
  useOperationsStore,
  type AcquisitionOrder,
  type DeficitQueueEntry,
  type FieldIncidentReport,
  type OperationsNavigationContext,
  type OpsActor,
  type VendorRecord,
  type WarehouseInventoryItem,
  type WarehouseOrderRequest,
} from "../../../operations/store"

export type LegacyReplenishmentSubView = "deficits" | "consolidated" | "acquisitions" | "events" | "general" | "history"

type ReplenishmentTab = "events" | "general" | "history"
type LineStatus = "To order" | "Ordered" | "Received"
type StatusFilter = "All" | LineStatus
type HistoryTypeFilter = "All" | "Ordered" | "Received"
type AlertLevel = "Overdue" | "Due soon"
type ExportScope = "Events" | "General" | "All"
type ExportPreset = "Today" | "Last 7 days" | "This month" | "Custom"

export type ReplenishmentLine = {
  id: string
  kind: "event" | "replacement"
  deficit?: DeficitQueueEntry
  report?: FieldIncidentReport
  standaloneOrder?: AcquisitionOrder
  sourceLabel?: "Stock request" | "Damage & Missing"
  eventId: string
  eventTitle: string
  eventDateKey?: string
  receivedDateKey?: string
  assetId: string
  assetCode: string
  assetName: string
  needed: number
  inStock: number
  missing: number
  onTheWay: number
  stillToOrder: number
  totalOrderedQty: number
  totalReceivedQty: number
  status: LineStatus
  linkedOrders: AcquisitionOrder[]
  openOrders: AcquisitionOrder[]
  primaryVendor?: VendorRecord
  orderByDateKey?: string
  daysUntilEvent?: number
  alertLevel?: AlertLevel
}

type EventGroup = {
  eventId: string
  eventTitle: string
  orderRequest?: WarehouseOrderRequest
  eventDateKey?: string
  receivedDateKey?: string
  lines: ReplenishmentLine[]
  itemsShort: number
  unitsShort: number
  overdueCount: number
  dueSoonCount: number
  status: LineStatus
}

type HistoryEntry = {
  id: string
  lineId: string
  kind: "event" | "replacement"
  type: "Ordered" | "Received"
  orderId: string
  timestamp: string
  timestampMs: number
  manilaDateKey: string
  manilaMonthKey: string
  manilaYear: string
  assetId: string
  assetCode: string
  assetName: string
  quantity: number
  supplierName: string
  eventId: string
  contextLabel: string
  note: string
  lineStatus: LineStatus
  order: AcquisitionOrder
}

function mapInitialSubViewToTab(
  subView?: LegacyReplenishmentSubView,
  initialEventId?: string,
): ReplenishmentTab {
  if (subView === "history" || subView === "acquisitions") return "history"
  if (subView === "general" || initialEventId === GENERAL_STOCKROOM_EVENT_ID) {
    return "general"
  }
  return "events"
}

function toManilaDateKey(value?: string): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (
    /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ||
    (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed) &&
      !/[Zz]|[+-]\d{2}:?\d{2}$/.test(trimmed))
  ) {
    return trimmed.slice(0, 10)
  }
  const parsed = Date.parse(trimmed)
  if (Number.isNaN(parsed)) return undefined
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: MANILA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(parsed))
}

function getTodayManilaDateKey(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: MANILA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date())
}

function manilaDaysBetween(fromDateKey: string, toDateKey: string): number {
  const a = new Date(`${fromDateKey}T12:00:00+08:00`).getTime()
  const b = new Date(`${toDateKey}T12:00:00+08:00`).getTime()
  return Math.round((b - a) / 86_400_000)
}

function shiftManilaDateKey(dateKey: string, deltaDays: number): string {
  const dt = new Date(`${dateKey}T12:00:00+08:00`)
  dt.setUTCDate(dt.getUTCDate() + deltaDays)
  return dt.toISOString().slice(0, 10)
}

function formatManilaDayTile(
  dateKey?: string,
): {
  day: string
  month: string
} {
  if (!dateKey) return { day: "—", month: "TBD" }
  const dt = new Date(`${dateKey}T12:00:00+08:00`)
  if (Number.isNaN(dt.getTime())) return { day: "—", month: "TBD" }
  return {
    day: new Intl.DateTimeFormat("en-US", {
      timeZone: MANILA_TIME_ZONE,
      day: "numeric",
    }).format(dt),
    month: new Intl.DateTimeFormat("en-US", {
      timeZone: MANILA_TIME_ZONE,
      month: "short",
    })
      .format(dt)
      .toUpperCase(),
  }
}

function formatManilaDateLong(dateKey?: string): string {
  if (!dateKey) return "Date not scheduled"
  const dt = new Date(`${dateKey}T12:00:00+08:00`)
  if (Number.isNaN(dt.getTime())) return dateKey
  return new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TIME_ZONE,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(dt)
}

function formatManilaDateShort(dateKey?: string): string {
  if (!dateKey) return "—"
  const dt = new Date(`${dateKey}T12:00:00+08:00`)
  if (Number.isNaN(dt.getTime())) return dateKey
  return new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TIME_ZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(dt)
}

function formatManilaMonthHeading(monthKey: string): string {
  const dt = new Date(`${monthKey}-01T12:00:00+08:00`)
  if (Number.isNaN(dt.getTime())) return monthKey
  return new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TIME_ZONE,
    month: "long",
    year: "numeric",
  }).format(dt)
}

function formatManilaStamp(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return iso
  return `${fmtDateTime(ms)} ${TIMEZONE}`
}

function statusTone(status: LineStatus): "danger" | "info" | "success" {
  if (status === "Received") return "success"
  if (status === "Ordered") return "info"
  return "danger"
}

function statusPriority(status: LineStatus): number {
  if (status === "To order") return 0
  if (status === "Ordered") return 1
  return 2
}

function alertPriority(alert?: AlertLevel): number {
  if (alert === "Overdue") return 0
  if (alert === "Due soon") return 1
  return 2
}

function csvEscape(val: string | number | undefined): string {
  const str = String(val ?? "")
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

export function downloadCsv(
  filename: string,
  headers: string[],
  rows: (string | number | undefined)[][],
) {
  if (typeof window === "undefined") return
  const lines = [
    headers.map(csvEscape).join(","),
    ...rows.map((r) => r.map(csvEscape).join(",")),
  ]
  const blob = new Blob([lines.join("\n")], {
    type: "text/csv;charset=utf-8;",
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[ch] ?? ch,
  )
}

export default function ReplenishmentDeficitsModule({
  actor,
  initialEventId,
  initialSubView,
  onNavigate,
}: {
  actor: OpsActor
  initialEventId?: string
  initialSubView?: LegacyReplenishmentSubView
  onNavigate?: (
    route: string,
    ctx?: string | Partial<OperationsNavigationContext>,
  ) => void
}) {
  const state = useOperationsStore()
  const notify = useNotify()

  const todayManila = getTodayManilaDateKey()
  const currentMonthKey = todayManila.slice(0, 7)

  const [tab, setTab] = useState<ReplenishmentTab>(() =>
    mapInitialSubViewToTab(initialSubView, initialEventId),
  )

  // Events tab state
  const [query, setQuery] = useState("")
  const [eventFilter, setEventFilter] = useState<StatusFilter>("All")
  const [expandedEvents, setExpandedEvents] = useState<string[]>([])
  const [completeExpanded, setCompleteExpanded] = useState(false)

  // General tab state
  const [generalQuery, setGeneralQuery] = useState("")
  const [generalFilter, setGeneralFilter] = useState<StatusFilter>("All")

  // History tab state
  const [historyQuery, setHistoryQuery] = useState("")
  const [historyMonth, setHistoryMonth] = useState("All")
  const [historyYear, setHistoryYear] = useState("All")
  const [historyType, setHistoryType] = useState<HistoryTypeFilter>("All")
  const [historyEvent, setHistoryEvent] = useState(() =>
    initialSubView === "acquisitions" && initialEventId
      ? initialEventId
      : "All",
  )
  const [historyStatusFilter, setHistoryStatusFilter] =
    useState<StatusFilter>("All")
  const [historyLineFilter, setHistoryLineFilter] = useState("All")
  const [historyLimit, setHistoryLimit] = useState(25)

  // Drawer & receipt modal state
  const [activeLineId, setActiveLineId] = useState<string | null>(null)
  const lastDrawerLineRef = useRef<ReplenishmentLine | null>(null)
  const [orderQty, setOrderQty] = useState("1")
  const [orderedFromVendorId, setOrderedFromVendorId] = useState("")
  const [orderNote, setOrderNote] = useState("")
  const [orderError, setOrderError] = useState("")
  const [orderOpId, setOrderOpId] = useState("")
  const [orderBusy, setOrderBusy] = useState(false)

  const [drawerView, setDrawerView] = useState<"order" | "receipt">("order")
  const [receiveOrderId, setReceiveOrderId] = useState("")
  const [receiveQtyInput, setReceiveQtyInput] = useState("1")
  const [receiveError, setReceiveError] = useState("")
  const [receiptId, setReceiptId] = useState("")
  const [confirmReceiveOpen, setConfirmReceiveOpen] = useState(false)
  const [receiveBusy, setReceiveBusy] = useState(false)

  // Export modal state
  const [exportOpen, setExportOpen] = useState(false)
  const navCtx = useOperationsNavigationContext()

  useEffect(() => {
    if (tab === "events") {
      setExpandedEvents([])
    }
  }, [tab])

  useEffect(() => {
    if (initialSubView) {
      setTab(mapInitialSubViewToTab(initialSubView, initialEventId))
    }
    if (initialEventId) {
      if (initialSubView === "acquisitions" || initialSubView === "history") {
        setHistoryEvent(initialEventId)
      }
    }
  }, [initialSubView, initialEventId])

  const invById = useMemo(() => {
    const map = new Map<string, WarehouseInventoryItem>()
    for (const item of state.inventory) {
      map.set(item.assetId, item)
    }
    return map
  }, [state.inventory])

  const vendorById = useMemo(() => {
    const map = new Map<string, VendorRecord>()
    for (const v of state.vendors ?? []) {
      map.set(v.id, v)
    }
    return map
  }, [state.vendors])

  const orderByEventId = useMemo(() => {
    const map = new Map<string, WarehouseOrderRequest>()
    for (const o of state.orderRequests) {
      map.set(o.eventId, o)
    }
    return map
  }, [state.orderRequests])

  const activeVendorOptions = useMemo(() => {
    return getVendorSelectOptions(state.vendors ?? [], undefined, {
      vendorType: "Event Asset",
    })
  }, [state.vendors])

  // Build Event shortage lines + General replacement lines from real store records
  const { eventLines, replacementLines, lineById } = useMemo(() => {
    const evLines: ReplenishmentLine[] = []
    const repLines: ReplenishmentLine[] = []
    const matchedOrderIds = new Set<string>()
    const matchedEventAssets = new Set<string>()
    const matchedReportIds = new Set<string>()

    const computeTiming = (
      status: LineStatus,
      eventDateKey: string | undefined,
      primaryVendor: VendorRecord | undefined,
    ): {
      orderByDateKey?: string
      daysUntilEvent?: number
      alertLevel?: AlertLevel
    } => {
      if (!eventDateKey) return {}
      const daysUntilEvent = manilaDaysBetween(todayManila, eventDateKey)
      const leadDays = parseVendorLeadTimeDays(primaryVendor?.leadTime)
      const orderByDateKey =
        leadDays !== null
          ? shiftManilaDateKey(eventDateKey, -leadDays)
          : undefined

      if (status === "Received") {
        return { orderByDateKey, daysUntilEvent }
      }
      if (daysUntilEvent < 0) {
        return { orderByDateKey, daysUntilEvent, alertLevel: "Overdue" }
      }
      if (
        status === "To order" &&
        orderByDateKey &&
        manilaDaysBetween(todayManila, orderByDateKey) < 0
      ) {
        return { orderByDateKey, daysUntilEvent, alertLevel: "Overdue" }
      }
      if (
        daysUntilEvent <= 3 ||
        (status === "To order" &&
          orderByDateKey &&
          manilaDaysBetween(todayManila, orderByDateKey) <= 3)
      ) {
        return { orderByDateKey, daysUntilEvent, alertLevel: "Due soon" }
      }
      return { orderByDateKey, daysUntilEvent }
    }

    // 1. Event-bound lines: show all catalog stock lines for events that have at least one shortage or linked order,
    //    matching the v0 screenshot (showing both short items and covered/Received items in an event).
    const eventsWithShortagesOrOrders = new Set<string>()
    for (const def of state.deficitQueue) {
      if (
        !def.isGeneralStockroom &&
        def.eventId !== GENERAL_STOCKROOM_EVENT_ID
      ) {
        eventsWithShortagesOrOrders.add(def.eventId)
      }
    }
    for (const o of state.orderRequests) {
      if (!o.warehouseClosed && o.stockLines.some((s) => s.deficitQty > 0)) {
        eventsWithShortagesOrOrders.add(o.eventId)
      }
    }
    for (const acq of state.acquisitions) {
      if (acq.eventId && acq.eventId !== GENERAL_STOCKROOM_EVENT_ID) {
        eventsWithShortagesOrOrders.add(acq.eventId)
      }
    }

    for (const eventId of eventsWithShortagesOrOrders) {
      const orderReq = orderByEventId.get(eventId)
      const eventDateKey = toManilaDateKey(orderReq?.startDateTime)
      const receivedDateKey = toManilaDateKey(orderReq?.approvedAt)

      // Stock lines from the authoritative OrderRequest
      for (const sl of orderReq?.stockLines ?? []) {
        const pairKey = `${eventId}::${sl.assetId}`
        matchedEventAssets.add(pairKey)

        const def = state.deficitQueue.find(
          (d) =>
            d.eventId === eventId &&
            d.assetId === sl.assetId &&
            !d.isGeneralStockroom,
        )
        const inv = invById.get(sl.assetId)
        const primaryVendor = inv?.primaryVendorId
          ? vendorById.get(inv.primaryVendorId)
          : undefined

        const linkedOrders = state.acquisitions.filter((acq) => {
          const ids = [
            ...(acq.deficitId ? [acq.deficitId] : []),
            ...(acq.deficitIds ?? []),
          ]
          if (def && ids.includes(def.id)) return true
          return acq.eventId === eventId && acq.assetId === sl.assetId
        })
        for (const lo of linkedOrders) matchedOrderIds.add(lo.id)

        const openOrders = linkedOrders.filter(
          (a) =>
            a.status !== "Received & Stocked" &&
            Math.max(0, a.quantity - (a.receivedQty ?? 0)) > 0,
        )
        const onTheWay = def
          ? getPendingOrderedQtyForDeficit(state, def.id) +
          openOrders
            .filter(
              (a) =>
                !a.deficitId && (!a.deficitIds || a.deficitIds.length === 0),
            )
            .reduce(
              (s, a) => s + Math.max(0, a.quantity - (a.receivedQty ?? 0)),
              0,
            )
          : openOrders.reduce(
            (s, a) => s + Math.max(0, a.quantity - (a.receivedQty ?? 0)),
            0,
          )

        const totalOrderedQty = linkedOrders.reduce((s, a) => s + a.quantity, 0)
        const totalReceivedQty = linkedOrders.reduce(
          (s, a) =>
            s +
            (a.receivedQty ??
              (a.status === "Received & Stocked" ? a.quantity : 0)),
          0,
        )
        const missing = Math.max(0, sl.deficitQty)
        const stillToOrder = Math.max(0, missing - onTheWay)
        const status: LineStatus =
          missing === 0 ? "Received" : stillToOrder > 0 ? "To order" : "Ordered"
        const timing = computeTiming(status, eventDateKey, primaryVendor)

        evLines.push({
          id: `event:${eventId}:${sl.assetId}`,
          kind: "event",
          deficit: def,
          eventId,
          eventTitle: orderReq?.eventTitle ?? def?.eventTitle ?? eventId,
          eventDateKey,
          receivedDateKey,
          assetId: sl.assetId,
          assetCode: inv?.assetCode ?? sl.assetCode,
          assetName: inv?.name ?? sl.name,
          needed: sl.approvedRequestedQty,
          inStock: inv?.availableStock ?? 0,
          missing,
          onTheWay,
          stillToOrder,
          totalOrderedQty,
          totalReceivedQty,
          status,
          linkedOrders,
          openOrders,
          primaryVendor,
          ...timing,
        })
      }

      // Any manual event deficits not in OrderRequest.stockLines
      for (const def of state.deficitQueue) {
        if (
          def.eventId !== eventId ||
          def.isGeneralStockroom ||
          matchedEventAssets.has(`${eventId}::${def.assetId}`)
        ) {
          continue
        }
        matchedEventAssets.add(`${eventId}::${def.assetId}`)
        const inv = invById.get(def.assetId)
        const primaryVendor = inv?.primaryVendorId
          ? vendorById.get(inv.primaryVendorId)
          : undefined
        const linkedOrders = state.acquisitions.filter((acq) => {
          const ids = [
            ...(acq.deficitId ? [acq.deficitId] : []),
            ...(acq.deficitIds ?? []),
          ]
          return (
            ids.includes(def.id) ||
            (acq.eventId === eventId && acq.assetId === def.assetId)
          )
        })
        for (const lo of linkedOrders) matchedOrderIds.add(lo.id)

        const openOrders = linkedOrders.filter(
          (a) =>
            a.status !== "Received & Stocked" &&
            Math.max(0, a.quantity - (a.receivedQty ?? 0)) > 0,
        )
        const onTheWay = getPendingOrderedQtyForDeficit(state, def.id)
        const totalOrderedQty = linkedOrders.reduce((s, a) => s + a.quantity, 0)
        const totalReceivedQty = linkedOrders.reduce(
          (s, a) =>
            s +
            (a.receivedQty ??
              (a.status === "Received & Stocked" ? a.quantity : 0)),
          0,
        )
        const missing =
          def.status === "Fulfilled" ? 0 : Math.max(0, def.shortageQty)
        const stillToOrder = Math.max(0, missing - onTheWay)
        const status: LineStatus =
          missing === 0 ? "Received" : stillToOrder > 0 ? "To order" : "Ordered"
        const timing = computeTiming(status, eventDateKey, primaryVendor)

        evLines.push({
          id: `event:${eventId}:${def.assetId}`,
          kind: "event",
          deficit: def,
          eventId,
          eventTitle: orderReq?.eventTitle ?? def.eventTitle,
          eventDateKey,
          receivedDateKey,
          assetId: def.assetId,
          assetCode: inv?.assetCode ?? def.assetCode,
          assetName: inv?.name ?? def.assetName,
          needed: def.requiredQty ?? def.initialShortageQty ?? def.shortageQty,
          inStock: inv?.availableStock ?? 0,
          missing,
          onTheWay,
          stillToOrder,
          totalOrderedQty,
          totalReceivedQty,
          status,
          linkedOrders,
          openOrders,
          primaryVendor,
          ...timing,
        })
      }
    }

    // 2. General replacements linked to validated (Resolved, non-Recovered) Damage/Missing FieldIncidentReports
    for (const report of state.incidentReports) {
      if (
        report.resolutionStatus !== "Resolved" ||
        report.resolutionType === "Recovered"
      ) {
        continue
      }
      const inv = state.inventory.find(
        (i) =>
          (report.lineId && i.assetId === report.lineId) ||
          i.assetCode === report.itemCode ||
          i.name.toLowerCase() === report.itemName.toLowerCase(),
      )
      if (!inv) continue

      matchedReportIds.add(report.id)
      const primaryVendor = inv.primaryVendorId
        ? vendorById.get(inv.primaryVendorId)
        : undefined
      const linkedOrders = state.acquisitions.filter(
        (a) => a.reportId === report.id,
      )
      for (const lo of linkedOrders) matchedOrderIds.add(lo.id)

      const openOrders = linkedOrders.filter(
        (a) =>
          a.status !== "Received & Stocked" &&
          Math.max(0, a.quantity - (a.receivedQty ?? 0)) > 0,
      )
      const onTheWay = openOrders.reduce(
        (s, a) => s + Math.max(0, a.quantity - (a.receivedQty ?? 0)),
        0,
      )
      const totalOrderedQty = linkedOrders.reduce((s, a) => s + a.quantity, 0)
      const totalReceivedQty = linkedOrders.reduce(
        (s, a) =>
          s +
          (a.receivedQty ??
            (a.status === "Received & Stocked" ? a.quantity : 0)),
        0,
      )
      const missing = Math.max(0, report.quantity - totalReceivedQty)
      const stillToOrder = Math.max(0, missing - onTheWay)
      const status: LineStatus =
        missing === 0 ? "Received" : stillToOrder > 0 ? "To order" : "Ordered"

      const resolvedKey = toManilaDateKey(
        report.resolvedAt ?? report.submittedAt,
      )
      const orderByDateKey = resolvedKey
        ? shiftManilaDateKey(resolvedKey, 3)
        : undefined
      let alertLevel: AlertLevel | undefined
      if (status === "To order" && orderByDateKey) {
        const diff = manilaDaysBetween(todayManila, orderByDateKey)
        if (diff < 0) alertLevel = "Overdue"
        else if (diff <= 3) alertLevel = "Due soon"
      }

      repLines.push({
        id: `replacement:${report.id}`,
        kind: "replacement",
        report,
        sourceLabel: "Damage & Missing",
        eventId: GENERAL_STOCKROOM_EVENT_ID,
        eventTitle: `Replacement for ${report.reportType.toLowerCase()} report (${report.eventTitle})`,
        assetId: inv.assetId,
        assetCode: inv.assetCode,
        assetName: inv.name,
        needed: report.quantity,
        inStock: inv.availableStock,
        missing,
        onTheWay,
        stillToOrder,
        totalOrderedQty,
        totalReceivedQty,
        status,
        linkedOrders,
        openOrders,
        primaryVendor,
        orderByDateKey,
        alertLevel,
      })
    }

    // 3. Preserve access to any existing general stockroom DeficitQueueEntry records (e.g. from existing data or scripts)
    for (const def of state.deficitQueue) {
      const isGen =
        Boolean(def.isGeneralStockroom) ||
        def.eventId === GENERAL_STOCKROOM_EVENT_ID
      if (!isGen) continue
      if (def.reportId && matchedReportIds.has(def.reportId)) continue

      const inv = invById.get(def.assetId)
      const primaryVendor = inv?.primaryVendorId
        ? vendorById.get(inv.primaryVendorId)
        : undefined
      const linkedOrders = state.acquisitions.filter((acq) => {
        const ids = [
          ...(acq.deficitId ? [acq.deficitId] : []),
          ...(acq.deficitIds ?? []),
        ]
        return ids.includes(def.id)
      })
      for (const lo of linkedOrders) matchedOrderIds.add(lo.id)

      const openOrders = linkedOrders.filter(
        (a) =>
          a.status !== "Received & Stocked" &&
          Math.max(0, a.quantity - (a.receivedQty ?? 0)) > 0,
      )
      const onTheWay = getPendingOrderedQtyForDeficit(state, def.id)
      const totalOrderedQty = linkedOrders.reduce((s, a) => s + a.quantity, 0)
      const totalReceivedQty = linkedOrders.reduce(
        (s, a) =>
          s +
          (a.receivedQty ??
            (a.status === "Received & Stocked" ? a.quantity : 0)),
        0,
      )
      const missing =
        def.status === "Fulfilled" ? 0 : Math.max(0, def.shortageQty)
      const stillToOrder = Math.max(0, missing - onTheWay)
      const status: LineStatus =
        missing === 0 ? "Received" : stillToOrder > 0 ? "To order" : "Ordered"

      repLines.push({
        id: `general:${def.id}`,
        kind: "replacement",
        deficit: def,
        sourceLabel: def.reportId ? "Damage & Missing" : "Stock request",
        eventId: GENERAL_STOCKROOM_EVENT_ID,
        eventTitle: GENERAL_STOCKROOM_EVENT_TITLE,
        assetId: def.assetId,
        assetCode: inv?.assetCode ?? def.assetCode,
        assetName: inv?.name ?? def.assetName,
        needed: def.initialShortageQty ?? missing + totalReceivedQty,
        inStock: inv?.availableStock ?? 0,
        missing,
        onTheWay,
        stillToOrder,
        totalOrderedQty,
        totalReceivedQty,
        status,
        linkedOrders,
        openOrders,
        primaryVendor,
      })
    }

    const lineMap = new Map<string, ReplenishmentLine>()
    for (const l of evLines) lineMap.set(l.id, l)
    for (const l of repLines) lineMap.set(l.id, l)

    return {
      eventLines: evLines,
      replacementLines: repLines,
      lineById: lineMap,
    }
  }, [state, invById, vendorById, orderByEventId, todayManila])

  const sortLines = (lines: ReplenishmentLine[]) =>
    [...lines].sort(
      (a, b) =>
        statusPriority(a.status) - statusPriority(b.status) ||
        alertPriority(a.alertLevel) - alertPriority(b.alertLevel) ||
        (a.orderByDateKey ?? a.eventDateKey ?? "9999-99-99").localeCompare(
          b.orderByDateKey ?? b.eventDateKey ?? "9999-99-99",
        ) ||
        a.assetName.localeCompare(b.assetName),
    )

  // Group Event replenishment lines by Event (only items that needed replenishment: To order, Ordered, or Received)
  const sortedEventGroups = useMemo<EventGroup[]>(() => {
    const groupsMap = new Map<string, ReplenishmentLine[]>()
    for (const line of eventLines) {
      const neededReplenishment =
        Boolean(line.deficit) ||
        line.missing > 0 ||
        line.stillToOrder > 0 ||
        line.onTheWay > 0 ||
        line.linkedOrders.length > 0
      if (!neededReplenishment) continue
      const list = groupsMap.get(line.eventId) ?? []
      list.push(line)
      groupsMap.set(line.eventId, list)
    }

    const list: EventGroup[] = []
    for (const [eventId, lines] of groupsMap.entries()) {
      const orderReq = orderByEventId.get(eventId)
      const first = lines[0]
      const shortLines = lines.filter((l) => l.missing > 0)
      const unitsShort = shortLines.reduce((s, l) => s + l.missing, 0)
      const stillToOrder = lines.reduce((s, l) => s + l.stillToOrder, 0)
      const overdueCount = lines.filter(
        (l) => l.alertLevel === "Overdue",
      ).length
      const dueSoonCount = lines.filter(
        (l) => l.alertLevel === "Due soon",
      ).length

      const status: LineStatus =
        unitsShort === 0
          ? "Received"
          : stillToOrder === 0
            ? "Ordered"
            : "To order"

      list.push({
        eventId,
        eventTitle: orderReq?.eventTitle ?? first.eventTitle,
        orderRequest: orderReq,
        eventDateKey: first.eventDateKey,
        receivedDateKey: first.receivedDateKey,
        lines,
        itemsShort: shortLines.length,
        unitsShort,
        overdueCount,
        dueSoonCount,
        status,
      })
    }

    list.sort((a, b) => {
      const aRank = a.overdueCount > 0 ? 0 : a.dueSoonCount > 0 ? 1 : 2
      const bRank = b.overdueCount > 0 ? 0 : b.dueSoonCount > 0 ? 1 : 2
      return (
        aRank - bRank ||
        statusPriority(a.status) - statusPriority(b.status) ||
        (a.eventDateKey ?? "9999-99-99").localeCompare(
          b.eventDateKey ?? "9999-99-99",
        ) ||
        a.eventTitle.localeCompare(b.eventTitle)
      )
    })

    return list
  }, [eventLines, orderByEventId])

  const filteredEvents = useMemo(() => {
    const q = query.trim().toLowerCase()
    return sortedEventGroups.filter((entry) => {
      if (eventFilter !== "All" && entry.status !== eventFilter) return false
      if (!q) return true
      const hay =
        `${entry.eventTitle} ${entry.lines.map((l) => l.assetName).join(" ")}`.toLowerCase()
      return hay.includes(q)
    })
  }, [sortedEventGroups, query, eventFilter])

  const activeEvents = useMemo(
    () => filteredEvents.filter((e) => e.status !== "Received"),
    [filteredEvents],
  )
  const completedEvents = useMemo(
    () => filteredEvents.filter((e) => e.status === "Received"),
    [filteredEvents],
  )

  const filteredGeneralLines = useMemo(() => {
    const q = generalQuery.trim().toLowerCase()
    return sortLines(
      replacementLines.filter((line) => {
        if (generalFilter !== "All" && line.status !== generalFilter) {
          return false
        }
        if (!q) return true
        const hay =
          `${line.assetName} ${line.assetCode} ${line.eventTitle} ${line.report?.id ?? ""}`.toLowerCase()
        return hay.includes(q)
      }),
    )
  }, [replacementLines, generalQuery, generalFilter])

  // Build chronological History entries (Ordered + Received) from state.acquisitions
  const allHistoryEntries = useMemo<HistoryEntry[]>(() => {
    const allLines = [...eventLines, ...replacementLines]
    const findLineForOrder = (
      acq: AcquisitionOrder,
    ): ReplenishmentLine | undefined => {
      const direct = allLines.find((l) =>
        l.linkedOrders.some((o) => o.id === acq.id),
      )
      if (direct) return direct
      if (acq.reportId) {
        return allLines.find((l) => l.report?.id === acq.reportId)
      }
      return allLines.find(
        (l) =>
          l.assetId === acq.assetId &&
          l.eventId === (acq.eventId || GENERAL_STOCKROOM_EVENT_ID),
      )
    }

    const entries: HistoryEntry[] = []
    for (const acq of state.acquisitions) {
      const matchedLine = findLineForOrder(acq)
      const isGen = !acq.eventId || acq.eventId === GENERAL_STOCKROOM_EVENT_ID
      const kind: "event" | "replacement" =
        matchedLine?.kind ?? (isGen || acq.reportId ? "replacement" : "event")
      const lineId =
        matchedLine?.id ??
        (acq.reportId
          ? `replacement:${acq.reportId}`
          : isGen
            ? `acq:${acq.id}`
            : `event:${acq.eventId}:${acq.assetId}`)
      const orderReq =
        !isGen && acq.eventId ? orderByEventId.get(acq.eventId) : undefined
      const contextLabel = acq.reportId
        ? (matchedLine?.eventTitle ?? "Replacement for damage report")
        : isGen
          ? GENERAL_STOCKROOM_EVENT_TITLE
          : (orderReq?.eventTitle ?? acq.eventTitle ?? acq.eventId ?? "Event")
      const lineStatus: LineStatus =
        matchedLine?.status ??
        (acq.status === "Received & Stocked" ? "Received" : "Ordered")

      const ordDateKey = toManilaDateKey(acq.createdAt) ?? todayManila
      const ordMs = Date.parse(acq.createdAt)
      entries.push({
        id: `ord-${acq.id}`,
        lineId,
        kind,
        type: "Ordered",
        orderId: acq.id,
        timestamp: acq.createdAt,
        timestampMs: Number.isNaN(ordMs) ? 0 : ordMs,
        manilaDateKey: ordDateKey,
        manilaMonthKey: ordDateKey.slice(0, 7),
        manilaYear: ordDateKey.slice(0, 4),
        assetId: acq.assetId,
        assetCode: acq.assetCode,
        assetName: acq.assetName,
        quantity: acq.quantity,
        supplierName: acq.supplierName,
        eventId: isGen
          ? GENERAL_STOCKROOM_EVENT_ID
          : (acq.eventId ?? GENERAL_STOCKROOM_EVENT_ID),
        contextLabel,
        note: acq.notes ?? "",
        lineStatus,
        order: acq,
      })

      if (acq.receiptHistory && acq.receiptHistory.length > 0) {
        for (const rcpt of acq.receiptHistory) {
          const rDateKey = toManilaDateKey(rcpt.receivedAt) ?? todayManila
          const rMs = Date.parse(rcpt.receivedAt)
          entries.push({
            id: `rcpt-${acq.id}-${rcpt.id}`,
            lineId,
            kind,
            type: "Received",
            orderId: acq.id,
            timestamp: rcpt.receivedAt,
            timestampMs: Number.isNaN(rMs) ? 0 : rMs + 1,
            manilaDateKey: rDateKey,
            manilaMonthKey: rDateKey.slice(0, 7),
            manilaYear: rDateKey.slice(0, 4),
            assetId: acq.assetId,
            assetCode: acq.assetCode,
            assetName: acq.assetName,
            quantity: rcpt.qty,
            supplierName: acq.supplierName,
            eventId: isGen
              ? GENERAL_STOCKROOM_EVENT_ID
              : (acq.eventId ?? GENERAL_STOCKROOM_EVENT_ID),
            contextLabel,
            note: rcpt.notes ?? "",
            lineStatus,
            order: acq,
          })
        }
      } else {
        const legacyRec =
          acq.receivedQty ??
          (acq.status === "Received & Stocked" ? acq.quantity : 0)
        if (legacyRec > 0) {
          const ts = acq.receivedAt ?? acq.createdAt
          const rDateKey = toManilaDateKey(ts) ?? todayManila
          const rMs = Date.parse(ts)
          entries.push({
            id: `rcpt-legacy-${acq.id}`,
            lineId,
            kind,
            type: "Received",
            orderId: acq.id,
            timestamp: ts,
            timestampMs: Number.isNaN(rMs) ? 0 : rMs + 1,
            manilaDateKey: rDateKey,
            manilaMonthKey: rDateKey.slice(0, 7),
            manilaYear: rDateKey.slice(0, 4),
            assetId: acq.assetId,
            assetCode: acq.assetCode,
            assetName: acq.assetName,
            quantity: legacyRec,
            supplierName: acq.supplierName,
            eventId: isGen
              ? GENERAL_STOCKROOM_EVENT_ID
              : (acq.eventId ?? GENERAL_STOCKROOM_EVENT_ID),
            contextLabel,
            note: acq.notes ?? "",
            lineStatus,
            order: acq,
          })
        }
      }
    }

    entries.sort((a, b) => b.timestampMs - a.timestampMs)
    return entries
  }, [
    state.acquisitions,
    eventLines,
    replacementLines,
    orderByEventId,
    todayManila,
  ])

  // Summary metrics matching the screenshot & v0 logic
  const summary = useMemo(() => {
    const allLines = [...eventLines, ...replacementLines]
    const toOrderLines = allLines.filter((l) => l.stillToOrder > 0)
    const overdueCount = toOrderLines.filter(
      (l) => l.alertLevel === "Overdue",
    ).length
    const orderedLines = allLines.filter((l) => l.onTheWay > 0)
    const receivedThisMonth = allHistoryEntries.filter(
      (e) =>
        e.type === "Received" &&
        e.manilaMonthKey === currentMonthKey &&
        e.manilaDateKey <= todayManila,
    )
    const receivedItemsCount = new Set(receivedThisMonth.map((e) => e.lineId))
      .size
    const receivedUnits = receivedThisMonth.reduce((s, e) => s + e.quantity, 0)
    const eventCountShort = sortedEventGroups.filter(
      (g) => g.unitsShort > 0,
    ).length

    return {
      toOrderCount: toOrderLines.length,
      toOrderUnits: toOrderLines.reduce((s, l) => s + l.stillToOrder, 0),
      overdueCount,
      orderedCount: orderedLines.length,
      orderedUnits: orderedLines.reduce((s, l) => s + l.onTheWay, 0),
      receivedItemsCount,
      receivedUnits,
      eventCountShort,
    }
  }, [
    eventLines,
    replacementLines,
    allHistoryEntries,
    currentMonthKey,
    todayManila,
    sortedEventGroups,
  ])

  const historyYears = useMemo(
    () =>
      Array.from(new Set(allHistoryEntries.map((e) => e.manilaYear)))
        .sort()
        .reverse(),
    [allHistoryEntries],
  )

  const historyEventOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const o of state.orderRequests) {
      map.set(o.eventId, o.eventTitle)
    }
    for (const e of allHistoryEntries) {
      if (e.eventId !== GENERAL_STOCKROOM_EVENT_ID) {
        map.set(e.eventId, e.contextLabel)
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }))
  }, [state.orderRequests, allHistoryEntries])

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase()
    return allHistoryEntries.filter((entry) => {
      if (
        q &&
        !`${entry.assetName} ${entry.assetCode} ${entry.contextLabel} ${entry.type} ${entry.supplierName} ${entry.note} ${entry.orderId}`
          .toLowerCase()
          .includes(q)
      ) {
        return false
      }
      if (
        historyMonth !== "All" &&
        entry.manilaMonthKey.slice(5, 7) !== historyMonth
      ) {
        return false
      }
      if (historyYear !== "All" && entry.manilaYear !== historyYear) {
        return false
      }
      if (historyType !== "All" && entry.type !== historyType) return false
      if (historyEvent !== "All" && entry.eventId !== historyEvent) return false
      if (historyLineFilter !== "All" && entry.lineId !== historyLineFilter) {
        return false
      }
      if (
        historyStatusFilter !== "All" &&
        entry.lineStatus !== historyStatusFilter
      ) {
        return false
      }
      return true
    })
  }, [
    allHistoryEntries,
    historyQuery,
    historyMonth,
    historyYear,
    historyType,
    historyEvent,
    historyLineFilter,
    historyStatusFilter,
  ])

  const shownHistory = filteredHistory.slice(0, historyLimit)

  const groupedHistory = useMemo(() => {
    const map = new Map<string, HistoryEntry[]>()
    for (const entry of shownHistory) {
      const list = map.get(entry.manilaMonthKey) ?? []
      list.push(entry)
      map.set(entry.manilaMonthKey, list)
    }
    return Array.from(map.entries()).map(
      ([monthKey, entries]) =>
        [formatManilaMonthHeading(monthKey), entries] as const,
    )
  }, [shownHistory])

  // Active drawer line (preserved during 300ms close animation)
  const liveDrawerLine = activeLineId
    ? (lineById.get(activeLineId) ?? null)
    : null
  if (liveDrawerLine) {
    lastDrawerLineRef.current = liveDrawerLine
  }
  const drawerLine = liveDrawerLine ?? lastDrawerLineRef.current

  function hasEligiblePrimaryVendorForLine(line: ReplenishmentLine | null | undefined): boolean {
    if (!line?.primaryVendor) return false
    if (line.primaryVendor.vendorType === "Rental Asset") return false
    return activeVendorOptions.some((o) => o.value === line.primaryVendor!.id)
  }

  function resolvePreferredVendorId(
    assetId: string,
    requestedVendorId?: string,
  ): string {
    if (
      requestedVendorId &&
      activeVendorOptions.some((o) => o.value === requestedVendorId)
    ) {
      return requestedVendorId
    }
    const inv = invById.get(assetId)
    if (
      inv?.primaryVendorId &&
      activeVendorOptions.some((o) => o.value === inv.primaryVendorId)
    ) {
      return inv.primaryVendorId
    }
    return ""
  }

  function openLineDrawer(line: ReplenishmentLine) {
    lastDrawerLineRef.current = line
    setActiveLineId(line.id)
    setDrawerView(line.stillToOrder > 0 ? "order" : "receipt")
    setOrderedFromVendorId(
      resolvePreferredVendorId(line.assetId, line.deficit?.preferredVendorId),
    )
    setOrderQty(String(Math.max(1, line.stillToOrder || 1)))
    setOrderNote("")
    setOrderError("")
    setOrderOpId(
      `acq-op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    )

    const firstOpen = line.openOrders[0]
    if (firstOpen) {
      setReceiveOrderId(firstOpen.id)
      setReceiveQtyInput(
        String(Math.max(1, firstOpen.quantity - (firstOpen.receivedQty ?? 0))),
      )
    } else {
      setReceiveOrderId("")
      setReceiveQtyInput("1")
    }
    setReceiveError("")
    setReceiptId(`rcpt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    setConfirmReceiveOpen(false)
  }

  useEffect(() => {
    if (!liveDrawerLine) return
    if (liveDrawerLine.stillToOrder > 0) {
      setOrderQty(String(liveDrawerLine.stillToOrder))
    } else if (liveDrawerLine.onTheWay > 0) {
      setDrawerView("receipt")
    }
    const existingOpen = liveDrawerLine.openOrders.find(
      (o) => o.id === receiveOrderId,
    )
    const targetOpen = existingOpen ?? liveDrawerLine.openOrders[0]
    if (targetOpen) {
      if (!existingOpen) {
        setReceiveOrderId(targetOpen.id)
        setReceiveQtyInput(
          String(Math.max(1, targetOpen.quantity - (targetOpen.receivedQty ?? 0))),
        )
      }
    } else {
      setReceiveOrderId("")
      setReceiveQtyInput("1")
    }
  }, [
    liveDrawerLine?.id,
    liveDrawerLine?.stillToOrder,
    liveDrawerLine?.onTheWay,
    liveDrawerLine?.openOrders.length,
  ])

  function closeLineDrawer() {
    if (orderBusy || receiveBusy) return
    setConfirmReceiveOpen(false)
    setActiveLineId(null)
  }

  async function handlePlaceOrder(e: FormEvent) {
    e.preventDefault()
    if (!liveDrawerLine || orderBusy) return
    setOrderError("")

    const requiresVendor = hasEligiblePrimaryVendorForLine(liveDrawerLine)
    if (requiresVendor && !orderedFromVendorId) {
      setOrderError("Select an active supplier before placing an order.")
      return
    }
    const parsedQty = liveDrawerLine.stillToOrder
    if (
      !Number.isFinite(parsedQty) ||
      !Number.isInteger(parsedQty) ||
      parsedQty < 1
    ) {
      setOrderError("No remaining units to order on this line.")
      return
    }

    setOrderBusy(true)
    try {
      const res = await createAcquisitionOrder({
        operationId: orderOpId || undefined,
        deficitIds: liveDrawerLine.deficit ? [liveDrawerLine.deficit.id] : [],
        reportId: liveDrawerLine.report?.id,
        eventId: liveDrawerLine.eventId,
        vendorId: orderedFromVendorId,
        assetId: liveDrawerLine.assetId,
        supplierName: "",
        quantity: parsedQty,
        unitCost: 0,
        actorName: actor.name,
        receiveImmediately: false,
        notes: orderNote,
      })
      if (!res.ok || (res as { savedToStorage?: boolean }).savedToStorage === false) {
        const errText = !res.ok
          ? res.error
          : (res as { persistenceWarning?: string }).persistenceWarning ||
              "Unable to save your changes. Please try again."
        setOrderError(errText)
        notifyMutationResult(notify, { ok: false, error: errText })
        return
      }
      notifyMutationResult(
        notify,
        res,
        res.order.supplierName
          ? `${parsedQty} ${liveDrawerLine.assetName} ordered from ${res.order.supplierName}.`
          : `${parsedQty} ${liveDrawerLine.assetName} marked as ordered.`,
      )
      setOrderNote("")
      setOrderOpId(
        `acq-op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      )
    } finally {
      setOrderBusy(false)
    }
  }

  const selectedReceiveOrder = useMemo(() => {
    if (!drawerLine) return null
    return (
      drawerLine.openOrders.find((o) => o.id === receiveOrderId) ??
      drawerLine.openOrders[0] ??
      null
    )
  }, [drawerLine, receiveOrderId])

  const selectedReceiveRemaining = selectedReceiveOrder
    ? Math.max(
      0,
      selectedReceiveOrder.quantity - (selectedReceiveOrder.receivedQty ?? 0),
    )
    : 0

  function formatOpenOrderOptionLabel(
    ord: AcquisitionOrder,
    idx: number,
  ): string {
    const rem = Math.max(0, ord.quantity - (ord.receivedQty ?? 0))
    const refLabel = ord.poNumber?.trim()
      ? ord.poNumber.trim()
      : `Order #${idx + 1} · ${formatManilaDateShort(toManilaDateKey(ord.createdAt))}`
    const supplierLabel = ord.supplierName || "Supplier not recorded"
    return `${refLabel} · ${supplierLabel} (${rem} remaining)`
  }

  useEffect(() => {
    const reqId = navCtx.requestId
    if (!reqId) return
    const match = replacementLines.find((l) => l.deficit?.id === reqId)
    if (match) {
      setTab("general")
      openLineDrawer(match)
      setOperationsNavigationContext({ requestId: undefined })
    }
  }, [navCtx.requestId, replacementLines])

  function handleOpenConfirmReceipt(e: FormEvent) {
    e.preventDefault()
    if (!selectedReceiveOrder || receiveBusy) return
    setReceiveError("")
    if (selectedReceiveRemaining < 1) {
      setReceiveError("No outstanding units remain on this order.")
      return
    }
    const qty = Math.floor(Number(receiveQtyInput))
    if (!Number.isFinite(qty) || qty < 1 || qty > selectedReceiveRemaining) {
      setReceiveError(
        `Enter a quantity between 1 and ${selectedReceiveRemaining}.`,
      )
      return
    }
    if (!receiptId) {
      setReceiptId(
        `rcpt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      )
    }
    setConfirmReceiveOpen(true)
  }

  async function handleConfirmReceipt() {
    if (!selectedReceiveOrder || receiveBusy || selectedReceiveRemaining < 1) {
      return
    }
    const qty = Math.floor(Number(receiveQtyInput))
    if (!Number.isFinite(qty) || qty < 1 || qty > selectedReceiveRemaining) {
      setReceiveError(
        `Enter a quantity between 1 and ${selectedReceiveRemaining}.`,
      )
      setConfirmReceiveOpen(false)
      return
    }
    setReceiveBusy(true)
    setReceiveError("")
    try {
      const beforeStock =
        invById.get(selectedReceiveOrder.assetId)?.availableStock ?? 0
      const res = await receiveAcquisitionOrder(selectedReceiveOrder.id, {
        receiveQty: qty,
        receiptId: receiptId || undefined,
        actorName: actor.name,
      })
      if (!res.ok || (res as { savedToStorage?: boolean }).savedToStorage === false) {
        const errText = !res.ok
          ? res.error
          : (res as { persistenceWarning?: string }).persistenceWarning ||
              "Unable to save your changes. Please try again."
        setReceiveError(errText)
        setConfirmReceiveOpen(false)
        notifyMutationResult(notify, { ok: false, error: errText })
        return
      }
      notifyMutationResult(
        notify,
        res,
        res.alreadyReceived
          ? `${selectedReceiveOrder.assetName} was already received.`
          : `${selectedReceiveOrder.assetName}: in stock ${beforeStock} → ${beforeStock + res.addedQty}.`,
      )
      setConfirmReceiveOpen(false)
      setReceiptId(
        `rcpt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      )
    } finally {
      setReceiveBusy(false)
    }
  }

  function selectSummaryStatus(status: LineStatus) {
    if (tab === "events") {
      setEventFilter((cur) => (cur === status ? "All" : status))
    } else if (tab === "general") {
      setGeneralFilter((cur) => (cur === status ? "All" : status))
    } else {
      setHistoryStatusFilter((cur) => (cur === status ? "All" : status))
    }
  }

  function exportFilteredHistory(print = false) {
    const headers = [
      "Date and time (GMT+8)",
      "Item",
      "Event / Context",
      "Type",
      "Quantity",
      "Supplier",
      "Status",
      "Note",
    ]
    const rows = filteredHistory.map((entry) => [
      formatManilaStamp(entry.timestamp),
      entry.assetName,
      entry.contextLabel,
      entry.type,
      entry.quantity,
      entry.supplierName || "Supplier not recorded",
      entry.lineStatus,
      entry.note || "—",
    ])

    if (print) {
      const win = window.open("", "_blank")
      if (!win) {
        notify("Allow pop-ups to open the print view.")
        return
      }
      const body = rows
        .map(
          (r) =>
            `<tr>${r.map((cell) => `<td>${escapeHtml(String(cell ?? ""))}</td>`).join("")}</tr>`,
        )
        .join("")
      win.document.write(
        `<html><head><title>LUMIÈRE · Replenishment history</title><style>body{font:12px Arial,sans-serif;padding:28px;color:#222}h1{font:24px Georgia,serif}table{border-collapse:collapse;width:100%;margin-top:14px}th,td{border:1px solid #ddd;padding:8px;text-align:left;vertical-align:top}th{background:#f3f4f6}</style></head><body><h1>LUMIÈRE · Replenishment history</h1><p>${rows.length} entries</p><table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table><script>window.onload=()=>window.print()</script></body></html>`,
      )
      win.document.close()
      return
    }

    downloadCsv(`replenishment-history-${todayManila}.csv`, headers, rows)
    notify("History report downloaded.")
  }

  const tabsConfig: {
    key: ReplenishmentTab
    label: string
    count?: number
  }[] = [
      {
        key: "events",
        label: "Events",
        ...(summary.eventCountShort > 0
          ? { count: summary.eventCountShort }
          : {}),
      },
      { key: "general", label: "General" },
      { key: "history", label: "History" },
    ]

  function onTabKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const i = tabsConfig.findIndex((t) => t.key === tab)
    const next =
      e.key === "ArrowRight"
        ? (i + 1) % tabsConfig.length
        : e.key === "ArrowLeft"
          ? (i - 1 + tabsConfig.length) % tabsConfig.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? tabsConfig.length - 1
              : -1
    if (next < 0) return
    e.preventDefault()
    const nextKey = tabsConfig[next].key
    setTab(nextKey)
    document.getElementById(`rep-tab-${nextKey}`)?.focus()
  }

  const toOrderActive =
    (tab === "events" && eventFilter === "To order") ||
    (tab === "general" && generalFilter === "To order") ||
    (tab === "history" && historyStatusFilter === "To order")
  const orderedActive =
    (tab === "events" && eventFilter === "Ordered") ||
    (tab === "general" && generalFilter === "Ordered") ||
    (tab === "history" && historyStatusFilter === "Ordered")
  const receivedActive =
    (tab === "events" && eventFilter === "Received") ||
    (tab === "general" && generalFilter === "Received") ||
    (tab === "history" && historyStatusFilter === "Received")

  const drawerUpdates = useMemo(() => {
    if (!drawerLine) return []
    return allHistoryEntries.filter((e) => e.lineId === drawerLine.id)
  }, [allHistoryEntries, drawerLine])

  return (
    <div className="space-y-5">
      <PageHeader
        crumbs={["Dashboard", "Replenishment"]}
        title="Replenishment"
        subtitle="Track stock for upcoming events and general inventory."
        actions={
          <button
            type="button"
            className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-border bg-transparent px-4 text-[14px] font-medium text-foreground transition-colors hover:bg-elev focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={() => setExportOpen(true)}
          >
            <Download size={16} className="shrink-0" aria-hidden />
            Export Report
          </button>
        }
      />

      {/* Three Summary Cards matching screenshot hierarchy */}
      <section
        aria-label="Replenishment summary"
        className="dashboard-surfaces"
      >
        <StatCards
          key={`${summarySession()?.accountId ?? 0}-warehouse-replenishment-summary`}
          userId={summarySession()?.accountId ?? 0}
          groupId="warehouse-replenishment-summary"
          gridCols="grid grid-cols-1 gap-4 md:grid-cols-3"
          data={[
            {
              id: "to-order",
              title: "To order",
              value: summary.toOrderCount,
              icon: AlertTriangle,
            },
            {
              id: "ordered",
              title: "Ordered",
              value: summary.orderedCount,
              icon: Truck,
            },
            {
              id: "received-this-month",
              title: "Received this month",
              value: summary.receivedItemsCount,
              icon: PackageCheck,
            },
          ]}
          renderCard={(card, handle) => {
            const config =
              card.id === "to-order"
                ? {
                  active: toOrderActive,
                  status: "To order" as const,
                  tooltip: `${summary.toOrderUnits} units to order`,
                  title: "To order",
                  count: summary.toOrderCount,
                  valueClassName: "text-amber-600 dark:text-amber-300",
                  description:
                    summary.overdueCount > 0
                      ? `${summary.overdueCount} overdue · Waiting for you to order`
                      : "Waiting for you to order",
                }
                : card.id === "ordered"
                  ? {
                    active: orderedActive,
                    status: "Ordered" as const,
                    tooltip: `${summary.orderedUnits} units on order`,
                    title: "Ordered",
                    count: summary.orderedCount,
                    valueClassName: "text-sky-600 dark:text-sky-300",
                    description: "Waiting for suppliers to deliver",
                  }
                  : {
                    active: receivedActive,
                    status: "Received" as const,
                    tooltip: `${summary.receivedUnits} units received this month`,
                    title: "Received this month",
                    count: summary.receivedItemsCount,
                    valueClassName: "text-emerald-600 dark:text-emerald-300",
                    description: "Delivered and added to stock",
                  }
            return (
              <Card
                className={cx(
                  "relative h-full overflow-hidden transition-colors",
                  config.active && "ring-2 ring-ring",
                )}
              >
                <Tooltip content={config.tooltip}>
                  <button
                    type="button"
                    aria-pressed={config.active}
                    onClick={() => selectSummaryStatus(config.status)}
                    className="flex h-full w-full cursor-pointer flex-col justify-between gap-3 p-5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    <span className="pr-8 text-[12px] font-medium text-muted-foreground">
                      {config.title}
                    </span>
                    <strong
                      className={cx(
                        "text-2xl font-semibold tabular-nums",
                        config.valueClassName,
                      )}
                    >
                      {config.count} {config.count === 1 ? "item" : "items"}
                    </strong>
                    <small className="text-xs text-muted-foreground">
                      {config.description}
                    </small>
                  </button>
                </Tooltip>
                <div className="absolute right-3 top-3 z-10">{handle}</div>
              </Card>
            )
          }}
        />
      </section>

      {/* Single Panel containing Events, General, and History */}
      <div className="dashboard-surfaces">
        <Card className="overflow-hidden">
          {/* Underline Tabs Header */}
          <div
            role="tablist"
            aria-label="Replenishment views"
            onKeyDown={onTabKeyDown}
            className="flex items-stretch gap-5 border-b border-line px-4 sm:px-5"
          >
            {tabsConfig.map((t) => {
              const active = tab === t.key
              return (
                <button
                  key={t.key}
                  id={`rep-tab-${t.key}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={`rep-panel-${t.key}`}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setTab(t.key)}
                  className={cx(
                    "relative inline-flex min-h-[46px] cursor-pointer items-center gap-2 border-b-2 px-1 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                    active
                      ? "border-foreground text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{t.label}</span>
                  {t.count !== undefined && (
                    <span className="inline-grid min-w-[20px] h-5 place-items-center rounded-full bg-warning/15 px-1.5 text-[11px] font-semibold tabular-nums text-warning">
                      {t.count}
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          {/* ================================================================
            TAB 1: EVENTS
           ================================================================ */}
          {tab === "events" && (
            <div
              id="rep-panel-events"
              role="tabpanel"
              aria-labelledby="rep-tab-events"
              className="space-y-4 p-4 sm:p-5"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="search-control w-full sm:max-w-xs">
                  <Input
                    icon={Search}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search events or items"
                    aria-label="Search upcoming events"
                  />
                </div>
                <div
                  role="group"
                  aria-label="Filter events"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {(["All", "To order", "Ordered", "Received"] as const).map(
                    (value) => {
                      const selected = eventFilter === value
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setEventFilter(value)}
                          className={cx(
                            "cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                            selected
                              ? "border-foreground/50 bg-fg/[0.1] text-foreground"
                              : "border-line bg-transparent text-muted-foreground hover:bg-fg/[0.04] hover:text-foreground",
                          )}
                        >
                          {value}
                        </button>
                      )
                    },
                  )}
                </div>
              </div>

              {filteredEvents.length === 0 ? (
                <EmptyPanel
                  title="No event replenishments found"
                  text="Try another search or change the status filter."
                />
              ) : (
                <div className="space-y-2.5">
                  {filteredEvents.map((entry) => (
                    <EventRowCard
                      key={entry.eventId}
                      entry={entry}
                      expanded={expandedEvents.includes(entry.eventId)}
                      onToggle={() =>
                        setExpandedEvents((cur) =>
                          cur.includes(entry.eventId)
                            ? cur.filter((id) => id !== entry.eventId)
                            : [...cur, entry.eventId],
                        )
                      }
                      lines={sortLines(entry.lines)}
                      onLog={openLineDrawer}
                      onOpenReport={
                        onNavigate
                          ? (report) =>
                            onNavigate("module-damage-missing-reports", {
                              eventId: report.eventId,
                              reportId: report.id,
                            })
                          : undefined
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ================================================================
            TAB 2: GENERAL (Damaged & Missing Replacements)
           ================================================================ */}
          {tab === "general" && (
            <div
              id="rep-panel-general"
              role="tabpanel"
              aria-labelledby="rep-tab-general"
              className="space-y-4 p-4 sm:p-5"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="search-control w-full sm:max-w-xs">
                  <Input
                    icon={Search}
                    value={generalQuery}
                    onChange={(e) => setGeneralQuery(e.target.value)}
                    placeholder="Search items or reports"
                    aria-label="Search general replacement lines"
                  />
                </div>
                <div
                  role="group"
                  aria-label="Filter general stock lines"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {(["All", "To order", "Ordered", "Received"] as const).map(
                    (value) => {
                      const selected = generalFilter === value
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setGeneralFilter(value)}
                          className={cx(
                            "cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                            selected
                              ? "border-foreground/50 bg-fg/[0.1] text-foreground"
                              : "border-line bg-transparent text-muted-foreground hover:bg-fg/[0.04] hover:text-foreground",
                          )}
                        >
                          {value}
                        </button>
                      )
                    },
                  )}
                </div>
              </div>

              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Stockroom replenishment
                </h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Track stock requests and replacements for damaged or missing assets.
                </p>
              </div>

              {filteredGeneralLines.length > 0 ? (
                <StockLinesTable
                  lines={filteredGeneralLines}
                  onLog={openLineDrawer}
                  onOpenReport={
                    onNavigate
                      ? (report) =>
                        onNavigate("module-damage-missing-reports", {
                          eventId: report.eventId,
                          reportId: report.id,
                        })
                      : undefined
                  }
                />
              ) : (
                <EmptyPanel
                  title="No replacement requests"
                  text="Validated damage and missing reports appear here."
                />
              )}
            </div>
          )}

          {/* ================================================================
            TAB 3: HISTORY
           ================================================================ */}
          {tab === "history" && (
            <div
              id="rep-panel-history"
              role="tabpanel"
              aria-labelledby="rep-tab-history"
              className="space-y-4 p-4 sm:p-5"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[1.5fr_repeat(4,minmax(120px,1fr))]">
                <div className="flex flex-col justify-end">
                  <div className="search-control">
                    <Input
                      icon={Search}
                      value={historyQuery}
                      onChange={(e) => {
                        setHistoryQuery(e.target.value)
                        setHistoryLimit(25)
                      }}
                      placeholder="Search item, supplier, event or note"
                      aria-label="Search replenishment history"
                    />
                  </div>
                </div>
                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-muted-foreground">
                    Month
                  </span>
                  <SelectField
                    label="Month"
                    value={historyMonth}
                    onChange={(v) => {
                      setHistoryMonth(v)
                      setHistoryLimit(25)
                    }}
                  >
                    <option value="All">All months</option>
                    {Array.from({ length: 12 }, (_, idx) =>
                      String(idx + 1).padStart(2, "0"),
                    ).map((m) => (
                      <option key={m} value={m}>
                        {new Intl.DateTimeFormat("en-US", {
                          month: "long",
                          timeZone: "UTC",
                        }).format(new Date(`2026-${m}-01T12:00:00Z`))}
                      </option>
                    ))}
                  </SelectField>
                </label>
                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-muted-foreground">
                    Year
                  </span>
                  <SelectField
                    label="Year"
                    value={historyYear}
                    onChange={(v) => {
                      setHistoryYear(v)
                      setHistoryLimit(25)
                    }}
                  >
                    <option value="All">All years</option>
                    {historyYears.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </SelectField>
                </label>
                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-muted-foreground">
                    Type
                  </span>
                  <SelectField
                    label="Type"
                    value={historyType}
                    onChange={(v) => {
                      setHistoryType(v as HistoryTypeFilter)
                      setHistoryLimit(25)
                    }}
                  >
                    <option value="All">All</option>
                    <option value="Ordered">Ordered</option>
                    <option value="Received">Received</option>
                  </SelectField>
                </label>
                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-muted-foreground">
                    Event
                  </span>
                  <SelectField
                    label="Event"
                    value={historyEvent}
                    onChange={(v) => {
                      setHistoryEvent(v)
                      setHistoryLimit(25)
                    }}
                  >
                    <option value="All">All events</option>
                    <option value={GENERAL_STOCKROOM_EVENT_ID}>
                      {GENERAL_STOCKROOM_EVENT_TITLE}
                    </option>
                    {historyEventOptions.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {ev.name}
                      </option>
                    ))}
                  </SelectField>
                </label>
              </div>

              {historyLineFilter !== "All" && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-fg/[0.03] px-3 py-2 text-xs text-muted-foreground">
                  <span>
                    Showing full history for{" "}
                    <strong className="text-foreground">
                      {lineById.get(historyLineFilter)?.assetName ??
                        "selected line"}
                    </strong>
                    .
                  </span>
                  <button
                    type="button"
                    onClick={() => setHistoryLineFilter("All")}
                    className="cursor-pointer font-semibold text-foreground hover:underline"
                  >
                    Clear line filter
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs tabular-nums text-muted-foreground">
                  {filteredHistory.length}{" "}
                  {filteredHistory.length === 1 ? "entry" : "entries"}
                </span>
                <div
                  role="group"
                  aria-label="Filter history status"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {(["All", "To order", "Ordered", "Received"] as const).map(
                    (value) => {
                      const selected = historyStatusFilter === value
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setHistoryStatusFilter(value)}
                          className={cx(
                            "cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                            selected
                              ? "border-foreground/50 bg-fg/[0.1] text-foreground"
                              : "border-line bg-transparent text-muted-foreground hover:bg-fg/[0.04] hover:text-foreground",
                          )}
                        >
                          {value}
                        </button>
                      )
                    },
                  )}
                </div>
              </div>

              {shownHistory.length > 0 ? (
                <div className="space-y-5">
                  {groupedHistory.map(([monthHeading, rows]) => (
                    <section key={monthHeading} className="space-y-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {monthHeading}
                      </h3>
                      <div className="overflow-x-auto">
                        <div className="divide-y divide-line border-t border-line">
                          <div
                            aria-hidden="true"
                            className="hidden bg-fg/[0.04] py-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground sm:grid sm:grid-cols-[155px_minmax(130px,1fr)_minmax(140px,1.2fr)_98px_80px_minmax(120px,1fr)_minmax(120px,1.4fr)] sm:items-center sm:gap-3"
                          >
                            <span className="pl-3">Date &amp; Time</span>
                            <span>Item</span>
                            <span>Context</span>
                            <span className="pl-2">Status</span>
                            <span>Quantity</span>
                            <span>Supplier</span>
                            <span>Note</span>
                          </div>
                          {rows.map((entry) => (
                            <article
                              key={entry.id}
                              className="grid grid-cols-1 gap-2 py-3 text-xs sm:grid-cols-[155px_minmax(130px,1fr)_minmax(140px,1.2fr)_98px_80px_minmax(120px,1fr)_minmax(120px,1.4fr)] sm:items-center sm:gap-3"
                            >
                              <time
                                dateTime={entry.timestamp}
                                className="pl-3 tabular-nums text-muted-foreground"
                              >
                                {formatManilaStamp(entry.timestamp)}
                              </time>
                              <strong className="break-words font-semibold text-foreground">
                                {entry.assetName}
                              </strong>
                              <Tooltip
                                content={entry.contextLabel}
                                onlyWhenTruncated
                              >
                                <span
                                  tabIndex={0}
                                  className="block truncate rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  {entry.contextLabel}
                                </span>
                              </Tooltip>
                              <div className="sm:pl-2">
                                <Badge
                                  tone={
                                    entry.type === "Received"
                                      ? "success"
                                      : "info"
                                  }
                                >
                                  {entry.type}
                                </Badge>
                              </div>
                              <span className="tabular-nums text-foreground">
                                {entry.quantity} units
                              </span>
                              <span className="break-words text-muted-foreground">
                                {entry.supplierName || "Supplier not recorded"}
                              </span>
                              <span className="break-words text-muted-foreground">
                                {entry.note || "—"}
                              </span>
                            </article>
                          ))}
                        </div>
                      </div>
                    </section>
                  ))}
                  {shownHistory.length < filteredHistory.length && (
                    <div className="flex justify-center pt-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setHistoryLimit((v) => v + 25)}
                      >
                        Load more
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <EmptyPanel
                  title="No history found"
                  text="Ordered and received entries matching these filters will appear here."
                />
              )}
            </div>
          )}
        </Card>
      </div>

      {/* ================================================================
          V0-STYLE STATUS / ORDER / RECEIPT DRAWER
         ================================================================ */}
      <Drawer
        open={Boolean(activeLineId && drawerLine)}
        collapseSidebar={false}
        onClose={closeLineDrawer}
        eyebrow={
          drawerLine
            ? `STATUS · ${drawerLine.kind === "replacement" ? "REPLACEMENT" : "EVENT"
            }`
            : undefined
        }
        title={drawerLine?.assetName ?? "Replenishment line"}
        subtitle={
          drawerLine
            ? drawerLine.kind === "replacement"
              ? drawerLine.eventTitle
              : drawerLine.eventTitle
            : undefined
        }
        headerClassName="pb-2.5"
        bodyClassName="pt-0 pb-4"
      >
        {drawerLine && (
          <div className="space-y-4 border-t border-line pt-3.5 text-[13px]">
            {/* Needed / In stock / Missing metric tiles */}
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg border border-line bg-fg/[0.03] px-3 py-2.5">
                <div className="text-[11px] text-muted-foreground">Needed</div>
                <div className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                  {drawerLine.needed}
                </div>
              </div>
              <div className="rounded-lg border border-line bg-fg/[0.03] px-3 py-2.5">
                <div className="text-[11px] text-muted-foreground">
                  In stock
                </div>
                <div className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                  {drawerLine.inStock}
                </div>
              </div>
              <div className="rounded-lg border border-line bg-fg/[0.03] px-3 py-2.5">
                <div className="text-[11px] text-muted-foreground">Missing</div>
                <div className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                  {drawerLine.missing}
                </div>
              </div>
            </div>

            {/* 3-Step Stepper: To order -> Ordered -> Received */}
            <ol
              aria-label={`Status progress: ${drawerLine.status}`}
              className="flex items-start justify-between gap-2 text-center text-xs"
            >
              {(["To order", "Ordered", "Received"] as const).map(
                (label, idx) => {
                  const step =
                    drawerLine.status === "To order"
                      ? 0
                      : drawerLine.status === "Ordered"
                        ? 1
                        : 2
                  const done =
                    drawerLine.status === "Received" || idx < step
                  const current =
                    drawerLine.status !== "Received" && idx === step
                  const lineDone =
                    drawerLine.status === "Received" || idx < step
                  return (
                    <Fragment key={label}>
                      <li className="flex flex-col items-center gap-1.5">
                        <span
                          className={cx(
                            "grid size-6 place-items-center rounded-full border text-[11px] font-semibold tabular-nums",
                            done
                              ? "border-success/40 bg-success/15 text-success"
                              : current
                                ? "border-foreground bg-foreground text-background"
                                : "border-line bg-fg/[0.03] text-muted-foreground",
                          )}
                        >
                          {done ? (
                            <Check size={12} aria-hidden="true" />
                          ) : (
                            idx + 1
                          )}
                        </span>
                        <span
                          className={cx(
                            current
                              ? "font-semibold text-foreground"
                              : "text-muted-foreground",
                          )}
                        >
                          {label}
                        </span>
                      </li>
                      {idx < 2 && (
                        <div
                          aria-hidden="true"
                          className={cx(
                            "mt-3 h-0.5 flex-1 rounded-full",
                            lineDone ? "bg-success/60" : "bg-line",
                          )}
                        />
                      )}
                    </Fragment>
                  )
                },
              )}
            </ol>

            {/* Latest update */}
            {drawerUpdates[0] && (
              <section className="space-y-1.5 border-t border-line pt-3.5">
                <h3 className="text-xs font-semibold text-foreground">
                  Latest update
                </h3>
                <div className="space-y-1.5 py-1 text-xs">
                  <div className="flex items-start gap-3">
                    <span
                      className={cx(
                        "grid size-7 shrink-0 place-items-center rounded-full",
                        drawerUpdates[0].type === "Received"
                          ? "bg-success/15 text-success"
                          : "bg-fg/[0.08] text-foreground",
                      )}
                    >
                      {drawerUpdates[0].type === "Received" ? (
                        <PackageCheck size={14} aria-hidden="true" />
                      ) : (
                        <Truck size={14} aria-hidden="true" />
                      )}
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold text-foreground">
                        {drawerUpdates[0].type} · {drawerUpdates[0].quantity}
                      </div>
                      <div className="text-muted-foreground">
                        {formatManilaStamp(drawerUpdates[0].timestamp)}
                        {drawerUpdates[0].type === "Ordered" &&
                          drawerUpdates[0].supplierName
                          ? ` · ${drawerUpdates[0].supplierName}`
                          : ""}
                      </div>
                    </div>
                  </div>
                  {drawerUpdates[0].note.trim() && (
                    <p className="break-words text-muted-foreground">
                      {drawerUpdates[0].type === "Ordered"
                        ? `Note: ${drawerUpdates[0].note.trim()}`
                        : drawerUpdates[0].note.trim()}
                    </p>
                  )}
                </div>
              </section>
            )}

            {/* Place order / Receive shipment section */}
            <section className="space-y-3 border-t border-line pt-3.5">
              {(() => {
                const isReceiveView =
                  drawerLine.onTheWay > 0 &&
                  Boolean(selectedReceiveOrder) &&
                  (drawerLine.stillToOrder === 0 || drawerView === "receipt")
                const canToggleView =
                  drawerLine.stillToOrder > 0 &&
                  drawerLine.openOrders.length > 0 &&
                  drawerLine.onTheWay > 0
                if (!isReceiveView && !canToggleView) return null
                return (
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      {isReceiveView && (
                        <>
                          <h3 className="text-xs font-semibold text-foreground">
                            Receive shipment
                          </h3>
                          {selectedReceiveOrder &&
                            drawerLine.openOrders.length === 1 && (
                              <p className="text-xs text-muted-foreground">
                                {selectedReceiveOrder.poNumber?.trim()
                                  ? `${selectedReceiveOrder.poNumber.trim()} · `
                                  : ""}
                                {selectedReceiveOrder.supplierName ||
                                  "Supplier not recorded"}
                                {(selectedReceiveOrder.receivedQty ?? 0) > 0
                                  ? ` (${selectedReceiveOrder.receivedQty} of ${selectedReceiveOrder.quantity} already received)`
                                  : ""}
                              </p>
                            )}
                        </>
                      )}
                    </div>
                    {canToggleView && (
                      <button
                        type="button"
                        onClick={() =>
                          setDrawerView((v) =>
                            v === "order" ? "receipt" : "order",
                          )
                        }
                        className="cursor-pointer text-xs font-semibold text-foreground/85 hover:text-foreground hover:underline"
                      >
                        {drawerView === "order"
                          ? `Record delivery (${drawerLine.onTheWay})`
                          : "Back to order"}
                      </button>
                    )}
                  </div>
                )
              })()}

              {drawerLine.stillToOrder > 0 &&
                (drawerView === "order" || drawerLine.openOrders.length === 0) && (
                  <form onSubmit={handlePlaceOrder} className="space-y-3">
                    {(drawerLine.orderByDateKey ||
                      drawerLine.deficit?.neededByDate?.trim() ||
                      drawerLine.alertLevel) && (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                          {drawerLine.orderByDateKey ? (
                            <span>
                              Order by{" "}
                              {formatManilaDateShort(drawerLine.orderByDateKey)}
                            </span>
                          ) : drawerLine.deficit?.neededByDate?.trim() ? (
                            <span>
                              Needed by{" "}
                              {formatManilaDateShort(
                                drawerLine.deficit.neededByDate.trim(),
                              )}
                            </span>
                          ) : (
                            <span />
                          )}
                          {drawerLine.alertLevel && (
                            <AlertChip level={drawerLine.alertLevel} />
                          )}
                        </div>
                      )}

                    {orderError && (
                      <div
                        role="alert"
                        className="rounded-lg border border-red-400/30 bg-red-400/10 px-3 py-2 text-xs text-red-400"
                      >
                        {orderError}
                      </div>
                    )}

                    <Field label="Quantity">
                      <div
                        aria-label="Order quantity"
                        className={cx(
                          fieldCls,
                          "flex items-center justify-between bg-elev/40 tabular-nums text-foreground",
                        )}
                      >
                        <span>{drawerLine.stillToOrder}</span>
                        <span className="text-xs text-muted-foreground">
                          {drawerLine.stillToOrder === 1 ? "unit" : "units"} remaining to order
                        </span>
                      </div>
                    </Field>

                    {(() => {
                      const hasEligiblePrimary = hasEligiblePrimaryVendorForLine(drawerLine)
                      return (
                        <label className="block">
                          <span className="mb-2 flex items-center justify-between gap-2 text-[14px] font-semibold text-foreground">
                            <span>
                              {hasEligiblePrimary ? "Ordered from *" : "Ordered from"}
                            </span>
                            {!hasEligiblePrimary && (
                              <span className="text-xs font-normal text-muted-foreground">
                                Optional
                              </span>
                            )}
                          </span>
                          <div className="relative">
                            <Dropdown
                              aria-label="Ordered from supplier"
                              value={orderedFromVendorId}
                              disabled={orderBusy || activeVendorOptions.length === 0}
                              onChange={(e) =>
                                setOrderedFromVendorId(e.target.value)
                              }
                              className={cx(
                                fieldCls,
                                "flex items-center appearance-none pr-9 text-left truncate",
                              )}
                            >
                              {activeVendorOptions.length === 0 ? (
                                <option value="">No eligible suppliers</option>
                              ) : (
                                <>
                                  {!hasEligiblePrimary && (
                                    <option value="">No supplier selected</option>
                                  )}
                                  {activeVendorOptions.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </>
                              )}
                            </Dropdown>
                            <ChevronDown
                              size={16}
                              aria-hidden="true"
                              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                            />
                          </div>
                          <span className="mt-1 block text-[11px] text-muted-foreground">
                            {drawerLine.primaryVendor &&
                              drawerLine.primaryVendor.vendorType !== "Rental Asset"
                              ? orderedFromVendorId === drawerLine.primaryVendor.id
                                ? "Primary vendor"
                                : `Primary vendor: ${drawerLine.primaryVendor.name}`
                              : "No eligible primary vendor set"}
                          </span>
                        </label>
                      )
                    })()}

                    <div className="border-t border-line pt-3">
                      <Field label="Note">
                        <textarea
                          rows={3}
                          maxLength={240}
                          value={orderNote}
                          onChange={(e) => setOrderNote(e.target.value)}
                          disabled={orderBusy}
                          placeholder="Delivery or PO note"
                          className={cx(fieldCls, "h-auto py-2")}
                          aria-label="Note"
                        />
                      </Field>
                    </div>

                    <Button
                      type="submit"
                      icon={orderBusy ? Loader2 : Truck}
                      disabled={
                        orderBusy ||
                        drawerLine.stillToOrder < 1
                      }
                      className="w-full justify-center"
                    >
                      {orderBusy
                        ? "Saving…"
                        : `Mark as Ordered · ${drawerLine.stillToOrder}`}
                    </Button>
                  </form>
                )}

              {drawerLine.onTheWay > 0 &&
                selectedReceiveOrder &&
                (drawerLine.stillToOrder === 0 || drawerView === "receipt") && (
                  <form
                    onSubmit={handleOpenConfirmReceipt}
                    className="space-y-3"
                  >
                    {receiveError && (
                      <div
                        role="alert"
                        className="rounded-lg border border-red-400/30 bg-red-400/10 px-3 py-2 text-xs text-red-400"
                      >
                        {receiveError}
                      </div>
                    )}

                    {drawerLine.openOrders.length > 1 && (
                      <Field label="Order to receive">
                        <SelectField
                          label="Order to receive"
                          value={selectedReceiveOrder.id}
                          onChange={(nextId) => {
                            setReceiveOrderId(nextId)
                            const ord = drawerLine.openOrders.find(
                              (o) => o.id === nextId,
                            )
                            if (ord) {
                              setReceiveQtyInput(
                                String(
                                  Math.max(1, ord.quantity - (ord.receivedQty ?? 0)),
                                ),
                              )
                            }
                          }}
                        >
                          {drawerLine.openOrders.map((ord, idx) => (
                            <option key={ord.id} value={ord.id}>
                              {formatOpenOrderOptionLabel(ord, idx)}
                            </option>
                          ))}
                        </SelectField>
                      </Field>
                    )}

                    <Field label="Quantity accepted">
                      <div
                        aria-readonly="true"
                        className="pointer-events-none flex h-10 w-full select-none items-center rounded-md border border-line bg-field px-3 text-[14px] tabular-nums text-muted-foreground dark:border-fg/[0.06] dark:bg-fg/[0.05]"
                      >
                        {receiveQtyInput}
                      </div>
                    </Field>

                    <Button
                      type="submit"
                      variant="solid"
                      icon={PackageCheck}
                      disabled={receiveBusy || selectedReceiveRemaining < 1}
                      className="w-full justify-center"
                    >
                      Receive {Math.min(selectedReceiveRemaining, Math.max(1, Math.floor(Number(receiveQtyInput) || 1)))} of {selectedReceiveRemaining}
                    </Button>

                    {drawerLine.kind === "event" &&
                      drawerLine.daysUntilEvent !== undefined &&
                      drawerLine.daysUntilEvent <= 3 && (
                        <div className="inline-flex items-center gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning">
                          <AlertTriangle size={13} aria-hidden="true" />
                          <span>
                            {drawerLine.daysUntilEvent < 0
                              ? "Delivery late, event date has passed"
                              : `Delivery late, event in ${drawerLine.daysUntilEvent} ${drawerLine.daysUntilEvent === 1
                                ? "day"
                                : "days"
                              }`}
                          </span>
                        </div>
                      )}
                  </form>
                )}

              {drawerLine.status === "Received" && (
                <p className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs text-warning">
                  This line is complete. No status update is needed.
                </p>
              )}

              <div className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-line bg-fg/[0.02] px-3 py-2 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <CalendarDays size={13} aria-hidden="true" />
                  <span>System date and time</span>
                </span>
                <span className="font-medium tabular-nums text-foreground">
                  {formatManilaStamp(new Date().toISOString())}
                </span>
              </div>
            </section>
          </div>
        )}
      </Drawer>

      {/* ================================================================
          CONFIRM RECEIPT MODAL
         ================================================================ */}
      <Modal
        open={confirmReceiveOpen && Boolean(selectedReceiveOrder && drawerLine)}
        onClose={() => {
          if (!receiveBusy) setConfirmReceiveOpen(false)
        }}
        title="Confirm receipt"
        compact
      >
        {selectedReceiveOrder && drawerLine && (
          <div className="space-y-4 text-[13px]">
            {(() => {
              const qty = Math.min(
                selectedReceiveRemaining,
                Math.max(1, Math.floor(Number(receiveQtyInput) || 1)),
              )
              const before = drawerLine.inStock
              const after = before + qty
              const orderRef = selectedReceiveOrder.poNumber?.trim()
                ? `${selectedReceiveOrder.poNumber.trim()} · ${selectedReceiveOrder.supplierName || "Supplier not recorded"}`
                : selectedReceiveOrder.supplierName || "Supplier not recorded"
              return (
                <div className="space-y-3">
                  <div>
                    <p className="text-sm font-semibold text-foreground">
                      {selectedReceiveOrder.assetName}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {orderRef}
                    </p>
                  </div>
                  <div className="space-y-2 rounded-xl border border-line bg-fg/[0.02] px-3.5 py-3 text-xs">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Stock</span>
                      <span className="font-semibold tabular-nums text-foreground">
                        {before} → {after}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-muted-foreground">Receiving</span>
                      <span className="font-semibold tabular-nums text-foreground">
                        {qty} {qty === 1 ? "unit" : "units"}
                      </span>
                    </div>
                  </div>
                </div>
              )
            })()}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={receiveBusy}
                onClick={() => setConfirmReceiveOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                icon={receiveBusy ? Loader2 : Check}
                disabled={receiveBusy}
                onClick={handleConfirmReceipt}
              >
                {receiveBusy ? "Saving…" : "Confirm received"}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* ================================================================
          EXPORT MODAL (History or Events/General scope)
         ================================================================ */}
      {exportOpen && (
        <ExportReportModal
          tab={tab}
          todayManila={todayManila}
          historyCount={filteredHistory.length}
          allHistory={allHistoryEntries}
          events={sortedEventGroups}
          onClose={() => setExportOpen(false)}
          onExportHistoryCsv={() => {
            exportFilteredHistory(false)
            setExportOpen(false)
          }}
          onExportHistoryPrint={() => exportFilteredHistory(true)}
          onNotify={notify}
        />
      )}
    </div>
  )
}

type EmptyPanelProps = {
  title: string
  text: string
}

function EmptyPanel({ title, text }: EmptyPanelProps) {
  return (
    <div className="flex min-h-[140px] flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-line p-6 text-center">
      <ClipboardList
        size={20}
        className="text-muted-foreground"
        aria-hidden="true"
      />
      <p className="text-xs font-semibold text-foreground">{title}</p>
      <p className="text-xs text-muted-foreground">{text}</p>
    </div>
  )
}

function AlertChip({ level }: { level: AlertLevel }) {
  if (level === "Overdue") {
    return (
      <Badge tone="danger">
        <span className="inline-flex items-center gap-1">
          <AlertTriangle size={11} aria-hidden="true" />
          <span>Overdue</span>
        </span>
      </Badge>
    )
  }
  return (
    <Badge tone="warning">
      <span className="inline-flex items-center gap-1">
        <Clock3 size={11} aria-hidden="true" />
        <span>Due soon</span>
      </span>
    </Badge>
  )
}

function EventRowCard({
  entry,
  expanded,
  onToggle,
  lines,
  onLog,
  onOpenReport,
}: {
  entry: EventGroup
  expanded: boolean
  onToggle: () => void
  lines: ReplenishmentLine[]
  onLog: (line: ReplenishmentLine) => void
  onOpenReport?: (report: FieldIncidentReport) => void
}) {
  const tile = formatManilaDayTile(entry.eventDateKey)

  return (
    <article className="overflow-hidden rounded-xl border border-line bg-card">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full cursor-pointer flex-col gap-3 px-3.5 py-3 text-left transition-colors hover:bg-fg/[0.03] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-11 w-10 shrink-0 flex-col items-center justify-center rounded-md border border-line bg-fg/[0.04] tabular-nums">
            <b className="text-[15px] font-semibold leading-none text-foreground">
              {tile.day}
            </b>
            <small className="mt-1 text-[9px] font-medium uppercase tracking-wider text-muted-foreground">
              {tile.month}
            </small>
          </span>
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[13px] font-semibold text-foreground">
              {entry.eventTitle}
            </b>
            <small className="mt-0.5 block truncate text-xs text-muted-foreground">
              {formatManilaDateLong(entry.eventDateKey)}
              {entry.receivedDateKey
                ? ` · Received ${formatManilaDateShort(entry.receivedDateKey)}`
                : ""}
            </small>
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 sm:shrink-0 sm:justify-end">
          <Badge tone={statusTone(entry.status)}>{entry.status}</Badge>
          <span className="min-w-[140px] text-right text-xs tabular-nums text-muted-foreground">
            {entry.itemsShort} {entry.itemsShort === 1 ? "item" : "items"}{" "}
            short, {entry.unitsShort.toLocaleString()} units
            {entry.overdueCount > 0
              ? ` · ${entry.overdueCount} overdue`
              : entry.dueSoonCount > 0
                ? ` · ${entry.dueSoonCount} due soon`
                : ""}
          </span>
          {expanded ? (
            <ChevronDown
              size={15}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          ) : (
            <ChevronRight
              size={15}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          )}
        </div>
      </button>

      {expanded && (
        <div className="border-t border-line bg-fg/[0.015] p-3.5">
          <div className="mb-2.5 text-sm text-muted-foreground">
            {lines.length} replenishment {lines.length === 1 ? "item" : "items"}
          </div>
          {lines.length > 0 ? (
            <StockLinesTable
              lines={lines}
              onLog={onLog}
              onOpenReport={onOpenReport}
            />
          ) : (
            <EmptyPanel
              title="No stock lines"
              text="This event has no catalog stock requirements."
            />
          )}
        </div>
      )}
    </article>
  )
}

export function StockLinesTable({
  lines,
  onLog,
  onOpenReport,
}: {
  lines: ReplenishmentLine[]
  onLog: (line: ReplenishmentLine) => void
  onOpenReport?: (report: FieldIncidentReport) => void
}) {
  return (
    <BoneRegion name="warehouse-replenishment-list" loading={false} hasData={lines.length > 0} statusLabel="Loading replenishment items…">
      {/* Desktop Table */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[780px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-line bg-fg/[0.04] text-xs font-medium text-muted-foreground">
              <th className="px-3 py-2.5 font-medium">Item</th>
              <th className="w-[92px] px-3 py-2.5 text-right font-medium">Needed</th>
              <th className="w-[92px] px-3 py-2.5 text-right font-medium">In stock</th>
              <th className="w-[92px] px-3 py-2.5 text-right font-medium">Missing</th>
              <th className="w-[116px] px-3 py-2.5 text-right font-medium">
                Units ordered
              </th>
              <th className="w-[140px] border-l border-line px-4 py-2.5 font-medium">
                Status
              </th>
              <th className="w-[184px] px-3 py-2.5 text-center font-medium">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {lines.map((line) => (
              <tr
                key={line.id}
                tabIndex={0}
                aria-label={`Open status and order history for ${line.assetName}`}
                onClick={(e) => {
                  if (
                    (e.target as HTMLElement).closest(
                      "button, a, input, select, textarea",
                    )
                  ) {
                    return
                  }
                  onLog(line)
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault()
                    onLog(line)
                  }
                }}
                className="cursor-pointer transition-colors hover:bg-fg/[0.05] focus-visible:bg-fg/[0.05] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <th scope="row" className="px-3 py-3 font-medium">
                  <div className="flex flex-col gap-1">
                    <span className="font-medium text-foreground">
                      {line.assetName}
                    </span>
                    {line.sourceLabel && (
                      <span className="text-xs font-normal text-muted-foreground">
                        Source: {line.sourceLabel}
                      </span>
                    )}
                    {line.deficit?.neededByDate && (
                      <span className="text-xs font-normal text-muted-foreground">
                        Needed by {formatManilaDateShort(line.deficit.neededByDate)}
                      </span>
                    )}
                    {line.status === "To order" && line.orderByDateKey && (
                      <div className="flex flex-wrap items-center gap-1.5 text-xs font-normal text-muted-foreground">
                        <span>
                          Order by {formatManilaDateShort(line.orderByDateKey)}
                        </span>
                        {line.alertLevel && (
                          <AlertChip level={line.alertLevel} />
                        )}
                      </div>
                    )}
                    {line.status === "Ordered" &&
                      line.kind === "event" &&
                      line.daysUntilEvent !== undefined &&
                      line.daysUntilEvent <= 3 &&
                      line.onTheWay > 0 && (
                        <span className="inline-flex items-center gap-1 text-xs font-normal text-warning">
                          <AlertTriangle size={12} aria-hidden="true" />
                          <span>
                            {line.daysUntilEvent < 0
                              ? "Delivery late, event date passed"
                              : `Delivery late, event in ${line.daysUntilEvent} ${line.daysUntilEvent === 1 ? "day" : "days"
                              }`}
                          </span>
                        </span>
                      )}
                    {line.report && onOpenReport && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onOpenReport(line.report!)
                        }}
                        className="w-fit cursor-pointer text-xs font-normal text-muted-foreground hover:text-foreground hover:underline"
                      >
                        View original report
                      </button>
                    )}
                  </div>
                </th>
                <td className="px-3 py-3 text-right tabular-nums text-foreground">
                  {line.needed}
                </td>
                <td className="px-3 py-3 text-right tabular-nums text-foreground">
                  {line.inStock}
                </td>
                <td className="px-3 py-3 text-right tabular-nums text-foreground">
                  {line.missing}
                </td>
                <td className="px-3 py-3 text-right tabular-nums text-foreground">
                  {line.onTheWay}
                </td>
                <td className="border-l border-line px-4 py-3">
                  <Badge tone={statusTone(line.status)}>{line.status}</Badge>
                </td>
                <td className="px-3 py-3 text-center">
                  {line.stillToOrder > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      icon={ClipboardList}
                      onClick={(e) => {
                        e.stopPropagation()
                        onLog(line)
                      }}
                      className="mx-auto whitespace-nowrap"
                    >
                      Mark as Ordered
                    </Button>
                  ) : line.onTheWay > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      icon={PackageCheck}
                      onClick={(e) => {
                        e.stopPropagation()
                        onLog(line)
                      }}
                      className="mx-auto whitespace-nowrap"
                    >
                      Mark as Received
                    </Button>
                  ) : (
                    <span className="block w-full text-center text-sm text-muted-foreground">
                      Received
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile Stacked Cards */}
      <div className="space-y-2.5 md:hidden">
        {lines.map((line) => (
          <div
            key={line.id}
            tabIndex={0}
            aria-label={`Open status and order history for ${line.assetName}`}
            onClick={(e) => {
              if (
                (e.target as HTMLElement).closest(
                  "button, a, input, select, textarea",
                )
              ) {
                return
              }
              onLog(line)
            }}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                onLog(line)
              }
            }}
            className="cursor-pointer space-y-2.5 rounded-lg border border-line bg-card p-3 text-xs transition-colors hover:bg-fg/[0.04] focus-visible:bg-fg/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold text-foreground">
                  {line.assetName}
                </div>
                {line.sourceLabel && (
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    Source: {line.sourceLabel}
                  </div>
                )}
                {line.status === "To order" && line.orderByDateKey && (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span>
                      Order by {formatManilaDateShort(line.orderByDateKey)}
                    </span>
                    {line.alertLevel && <AlertChip level={line.alertLevel} />}
                  </div>
                )}
                {line.report && onOpenReport && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onOpenReport(line.report!)
                    }}
                    className="mt-1 cursor-pointer text-[11px] text-muted-foreground hover:text-foreground hover:underline"
                  >
                    View original report
                  </button>
                )}
              </div>
              <Badge tone={statusTone(line.status)}>{line.status}</Badge>
            </div>
            <div className="grid grid-cols-4 gap-2 border-t border-line pt-2 text-[11px] tabular-nums">
              <div>
                <span className="block text-muted-foreground">Needed</span>
                <strong className="text-foreground">{line.needed}</strong>
              </div>
              <div>
                <span className="block text-muted-foreground">In stock</span>
                <strong className="text-foreground">{line.inStock}</strong>
              </div>
              <div>
                <span className="block text-muted-foreground">Missing</span>
                <strong className="text-foreground">{line.missing}</strong>
              </div>
              <div>
                <span className="block text-muted-foreground">Ordered</span>
                <strong className="text-foreground">{line.onTheWay}</strong>
              </div>
            </div>
            <div className="flex justify-end pt-1">
              {line.stillToOrder > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  icon={ClipboardList}
                  onClick={(e) => {
                    e.stopPropagation()
                    onLog(line)
                  }}
                >
                  Mark as Ordered
                </Button>
              ) : line.onTheWay > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  icon={PackageCheck}
                  onClick={(e) => {
                    e.stopPropagation()
                    onLog(line)
                  }}
                >
                  Mark as Received
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">Received</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </BoneRegion>
  )
}

function ExportReportModal({
  tab,
  todayManila,
  historyCount,
  allHistory,
  events,
  onClose,
  onExportHistoryCsv,
  onExportHistoryPrint,
  onNotify,
}: {
  tab: ReplenishmentTab
  todayManila: string
  historyCount: number
  allHistory: HistoryEntry[]
  events: EventGroup[]
  onClose: () => void
  onExportHistoryCsv: () => void
  onExportHistoryPrint: () => void
  onNotify: (msg: string) => void
}) {
  const [scope, setScope] = useState<ExportScope>("All")
  const [preset, setPreset] = useState<ExportPreset>("This month")
  const [from, setFrom] = useState(`${todayManila.slice(0, 8)}01`)
  const [to, setTo] = useState(todayManila)
  const [status, setStatus] = useState("All statuses")
  const [itemId, setItemId] = useState("")
  const [eventId, setEventId] = useState("")

  const start =
    preset === "Today"
      ? todayManila
      : preset === "Last 7 days"
        ? shiftManilaDateKey(todayManila, -6)
        : preset === "This month"
          ? `${todayManila.slice(0, 8)}01`
          : from
  const end = preset === "Custom" ? to : todayManila

  const availableItems = useMemo(() => {
    const map = new Map<string, string>()
    for (const e of allHistory) {
      map.set(e.assetId, e.assetName)
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }))
  }, [allHistory])

  const matchingRows = useMemo(
    () =>
      allHistory.filter((entry) => {
        if (entry.manilaDateKey < start || entry.manilaDateKey > end) {
          return false
        }
        if (
          scope !== "All" &&
          (scope === "Events"
            ? entry.kind !== "event"
            : entry.kind !== "replacement")
        ) {
          return false
        }
        if (status !== "All statuses" && entry.lineStatus !== status) {
          return false
        }
        if (itemId && entry.assetId !== itemId) return false
        if (eventId && entry.eventId !== eventId) return false
        return true
      }),
    [allHistory, start, end, scope, status, itemId, eventId],
  )

  const handleScopedCsv = () => {
    const headers = [
      "Date and time (GMT+8)",
      "Type",
      "Item",
      "Quantity",
      "Supplier",
      "Event / Context",
      "Status",
      "Note",
    ]
    const rows = matchingRows.map((e) => [
      formatManilaStamp(e.timestamp),
      e.type,
      e.assetName,
      e.quantity,
      e.supplierName || "Supplier not recorded",
      e.contextLabel,
      e.lineStatus,
      e.note || "—",
    ])
    downloadCsv(`lumiere-replenishment-${todayManila}.csv`, headers, rows)
    onNotify("CSV report downloaded.")
    onClose()
  }

  const handleScopedPrint = () => {
    const win = window.open("", "_blank")
    if (!win) {
      onNotify("Allow pop-ups to open the print view.")
      return
    }
    const headers = [
      "Date and time (GMT+8)",
      "Type",
      "Item",
      "Quantity",
      "Supplier",
      "Event / Context",
      "Status",
      "Note",
    ]
    const body = matchingRows
      .map(
        (e) =>
          `<tr><td>${escapeHtml(formatManilaStamp(e.timestamp))}</td><td>${escapeHtml(e.type)}</td><td>${escapeHtml(e.assetName)}</td><td>${e.quantity}</td><td>${escapeHtml(e.supplierName || "Supplier not recorded")}</td><td>${escapeHtml(e.contextLabel)}</td><td>${escapeHtml(e.lineStatus)}</td><td>${escapeHtml(e.note || "—")}</td></tr>`,
      )
      .join("")
    win.document.write(
      `<html><head><title>LUMIÈRE replenishment report</title><style>body{font:12px Arial,sans-serif;padding:28px;color:#222}h1{font:24px Georgia,serif}p{color:#555}table{border-collapse:collapse;width:100%;margin-top:12px}th,td{border:1px solid #ddd;padding:8px;text-align:left}th{background:#f3f4f6}</style></head><body><h1>LUMIÈRE · Replenishment report</h1><p>${escapeHtml(scope)} · ${escapeHtml(start)} to ${escapeHtml(end)} · ${matchingRows.length} rows</p><table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table><script>window.onload=()=>window.print()</script></body></html>`,
    )
    win.document.close()
  }

  if (tab === "history") {
    return (
      <Modal open onClose={onClose} title="Export report" compact>
        <div className="space-y-4 text-[13px]">
          <p className="text-muted-foreground">
            Export {historyCount} filtered{" "}
            {historyCount === 1 ? "record" : "records"} from History.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" className="mr-auto" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              icon={ArrowDownToLine}
              onClick={onExportHistoryCsv}
            >
              Download CSV
            </Button>
            <Button type="button" icon={Printer} onClick={onExportHistoryPrint}>
              Print or save as PDF
            </Button>
          </div>
        </div>
      </Modal>
    )
  }

  return (
    <Modal open onClose={onClose} title="Export report">
      <div className="space-y-4 text-[13px]">
        <p className="text-xs text-muted-foreground">
          Choose a scope and order or receipt date range. The preview updates as
          you filter.
        </p>

        <Field label="Scope *">
          <SelectField
            label="Scope"
            value={scope}
            onChange={(v) => setScope(v as ExportScope)}
          >
            <option value="Events">Events</option>
            <option value="General">General</option>
            <option value="All">All</option>
          </SelectField>
        </Field>

        <div
          role="group"
          aria-label="Date range"
          className="flex flex-wrap gap-1.5"
        >
          {(["Today", "Last 7 days", "This month", "Custom"] as const).map(
            (val) => {
              const selected = preset === val
              return (
                <button
                  key={val}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setPreset(val)
                    if (val === "Custom") {
                      setFrom(todayManila)
                      setTo(todayManila)
                    }
                  }}
                  className={cx(
                    "cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    selected
                      ? "border-foreground/50 bg-fg/[0.1] text-foreground"
                      : "border-line text-muted-foreground hover:text-foreground",
                  )}
                >
                  {val}
                </button>
              )
            },
          )}
        </div>

        {preset === "Custom" && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="From *">
              <DatePicker
                aria-label="From date"
                value={from}
                max={to}
                onChange={setFrom}
              />
            </Field>
            <Field label="To *">
              <DatePicker
                aria-label="To date"
                value={to}
                min={from}
                max={todayManila}
                onChange={setTo}
              />
            </Field>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Status">
              <SelectField label="Status" value={status} onChange={setStatus}>
                <option value="All statuses">All statuses</option>
                <option value="To order">To order</option>
                <option value="Ordered">Ordered</option>
                <option value="Received">Received</option>
              </SelectField>
            </Field>
          </div>
          <div className="min-w-0">
            <Field label="Item">
              <div className="relative">
                <SearchableDropdown
                  aria-label="Item"
                  value={itemId}
                  onChange={setItemId}
                  options={[
                    { value: "", label: "All items" },
                    ...availableItems.map((item) => ({
                      value: item.id,
                      label: item.name,
                    })),
                  ]}
                  placeholder="All items"
                  searchPlaceholder="Search items…"
                  emptyMessage="No matching items."
                  className={cx(fieldCls, "filter-control appearance-none pr-9")}
                />
                <ChevronDown
                  size={16}
                  aria-hidden
                  className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                />
              </div>
            </Field>
          </div>
          <div className="min-w-0">
            <Field label="Event">
              {(() => {
                const selectedEventLabel =
                  events.find((ev) => ev.eventId === eventId)?.eventTitle ??
                  "All events"
                return (
                  <div className="relative">
                    <Tooltip content={selectedEventLabel} onlyWhenTruncated>
                      <SearchableDropdown
                        aria-label="Event"
                        value={eventId}
                        onChange={setEventId}
                        options={[
                          { value: "", label: "All events" },
                          ...events.map((event) => ({
                            value: event.eventId,
                            label: event.eventTitle,
                          })),
                        ]}
                        placeholder="All events"
                        searchPlaceholder="Search events…"
                        emptyMessage="No matching events."
                        className={cx(
                          fieldCls,
                          "filter-control appearance-none pr-9",
                        )}
                      />
                    </Tooltip>
                    <ChevronDown
                      size={16}
                      aria-hidden="true"
                      className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                    />
                  </div>
                )
              })()}
            </Field>
          </div>
        </div>

        <div className="flex items-center justify-between rounded-lg border border-line bg-fg/[0.03] px-3.5 py-2.5 text-xs">
          <span className="text-muted-foreground">
            Matching order and receipt entries
          </span>
          <strong className="tabular-nums text-foreground">
            {matchingRows.length}
          </strong>
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-3">
          <Button type="button" variant="ghost" className="mr-auto" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            icon={ArrowDownToLine}
            onClick={handleScopedCsv}
          >
            Download CSV
          </Button>
          <Button type="button" icon={Printer} onClick={handleScopedPrint}>
            Print or save as PDF
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export { ReplenishmentDeficitsModule }
