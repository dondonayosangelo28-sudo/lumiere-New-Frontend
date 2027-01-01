import { useEffect, useMemo, useState } from "react"
import { CalendarDays, Search } from "lucide-react"
import { SelectField } from "../../../components/admin/AdminKit"
import Drawer from "../../../components/overlay/Drawer"
import FullscreenPhotoViewer from "../../../components/overlay/FullscreenPhotoViewer"
import DatePicker from "../../../components/ui/DatePicker"
import { Badge, Button, Card, Input } from "../../../components/ui/ui"
import { fmtDateTime } from "../../../auth/manilaTime"
import { textareaCls } from "../../event-manager/shared"
import {
  decideLeaveLetter,
  getAvailableGroundCrewAccounts,
  resolveLeaveCrewAccount,
  type CrewAccountRef,
  type LeaveLetterRecord,
  type LeaveLetterStatus,
  type OperationsStoreState,
  type OpsActor,
} from "../../../operations/store"
import { notifyMutationResult, useNotify } from "../warehouse-shared"
import {
  formatManilaShortDate,
  getCrewBookingsForRange,
  getInitials,
  getManilaTodayKey,
  getValidApprovedLeaves,
  inclusiveManilaDays,
  normalizeCrewEmail,
} from "./crewSchedulingUtils"

export type { LeaveLetterRecord, LeaveLetterStatus }

export default function LeaveLettersTab({
  state,
  actor,
  leaveLetters: leaveLettersProp,
  availableCrew: availableCrewProp,
}: {
  state: OperationsStoreState
  actor?: OpsActor
  leaveLetters?: ReadonlyArray<LeaveLetterRecord>
  availableCrew?: ReadonlyArray<CrewAccountRef>
}) {
  const notify = useNotify()
  const leaveLetters = leaveLettersProp ?? state.leaveLetters ?? []
  const availableCrew = useMemo(
    () => availableCrewProp ?? getAvailableGroundCrewAccounts(),
    [availableCrewProp],
  )
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [sortBy, setSortBy] = useState<string>("newest")
  const [reviewId, setReviewId] = useState<string | null>(null)
  const [photoPreview, setPhotoPreview] = useState<{ letterId: string; index: number } | null>(null)
  const [fromDate, setFromDate] = useState("")
  const [toDate, setToDate] = useState("")
  const [decisionNote, setDecisionNote] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const todayKey = getManilaTodayKey()

  const pendingCount = leaveLetters.filter(
    (l) => l.status === "Waiting for checking",
  ).length

  const filteredLetters = useMemo(() => {
    const q = search.trim().toLowerCase()
    return leaveLetters
      .filter((l) => {
        if (statusFilter !== "all" && l.status !== statusFilter) return false
        const nameText = typeof l.crewName === "string" ? l.crewName.toLowerCase() : ""
        const msgText = typeof l.message === "string" ? l.message.toLowerCase() : ""
        if (q && !nameText.includes(q) && !msgText.includes(q)) {
          return false
        }
        return true
      })
      .sort((a, b) => {
        const aPending = a.status === "Waiting for checking" ? 0 : 1
        const bPending = b.status === "Waiting for checking" ? 0 : 1
        if (aPending !== bPending) return aPending - bPending
        if (sortBy === "soonest") {
          const aStart = typeof (a.startDate ?? a.requestedStart) === "string" ? (a.startDate ?? a.requestedStart) : ""
          const bStart = typeof (b.startDate ?? b.requestedStart) === "string" ? (b.startDate ?? b.requestedStart) : ""
          return aStart.localeCompare(bStart)
        }
        const aSub = typeof a.submittedAt === "string" ? a.submittedAt : ""
        const bSub = typeof b.submittedAt === "string" ? b.submittedAt : ""
        return bSub.localeCompare(aSub)
      })
  }, [leaveLetters, search, sortBy, statusFilter])

  const activeLetter = useMemo(
    () => leaveLetters.find((l) => l.id === reviewId) ?? null,
    [leaveLetters, reviewId],
  )
  const previewPhotos = photoPreview && activeLetter?.id === photoPreview.letterId
    ? activeLetter.photoUrls
    : undefined

  useEffect(() => {
    if (!activeLetter) return
    setFromDate(activeLetter.startDate ?? activeLetter.requestedStart)
    setToDate(activeLetter.endDate ?? activeLetter.requestedEnd)
    setDecisionNote(activeLetter.decisionNote ?? "")
    setSubmitting(false)
  }, [
    activeLetter?.id,
    activeLetter?.startDate,
    activeLetter?.endDate,
    activeLetter?.requestedStart,
    activeLetter?.requestedEnd,
    activeLetter?.decisionNote,
  ])

  const isPending = activeLetter?.status === "Waiting for checking"
  const effectiveStart = isPending
    ? fromDate
    : (activeLetter?.startDate ?? activeLetter?.requestedStart ?? "")
  const effectiveEnd = isPending
    ? toDate
    : (activeLetter?.endDate ?? activeLetter?.requestedEnd ?? "")

  const hasBothDates = Boolean(effectiveStart && effectiveEnd)
  const datesValid = hasBothDates && effectiveEnd >= effectiveStart
  const durationDays = datesValid
    ? inclusiveManilaDays(effectiveStart, effectiveEnd)
    : 0
  const dateError = !hasBothDates
    ? "Both leave dates are required."
    : effectiveEnd < effectiveStart
      ? "To date cannot be before From date."
      : ""
  const declineError =
    dateError ||
    (decisionNote.trim().length < 3
      ? "Add a note of at least 3 characters to decline."
      : "")

  const crewResolution = useMemo(
    () =>
      activeLetter
        ? resolveLeaveCrewAccount(activeLetter, availableCrew)
        : null,
    [activeLetter, availableCrew],
  )
  const approvedLeaves = useMemo(
    () => getValidApprovedLeaves(leaveLetters, availableCrew),
    [availableCrew, leaveLetters],
  )

  const overlappingBookings = useMemo(() => {
    const emailKey = crewResolution?.resolved
      ? crewResolution.crewEmail
      : normalizeCrewEmail(activeLetter?.crewEmail)
    if (!activeLetter || !datesValid || !emailKey) return []
    const bookings = getCrewBookingsForRange(
      state,
      effectiveStart,
      effectiveEnd,
      undefined,
      approvedLeaves,
    )
    return bookings.get(emailKey) ?? []
  }, [
    activeLetter,
    approvedLeaves,
    crewResolution,
    datesValid,
    effectiveEnd,
    effectiveStart,
    state,
  ])

  const handleDecision = async (decision: "Approved" | "Declined") => {
    if (!activeLetter || !actor) return
    setSubmitting(true)
    const res = await decideLeaveLetter(actor, {
      leaveId: activeLetter.id,
      decision,
      startDate: effectiveStart,
      endDate: effectiveEnd,
      note: decisionNote.trim() || undefined,
    })
    setSubmitting(false)
    notifyMutationResult(
      notify,
      res,
      decision === "Approved"
        ? `Approved leave letter for ${activeLetter.crewName}.`
        : `Declined leave letter for ${activeLetter.crewName}.`,
    )
    if (res.ok) {
      setReviewId(null)
    }
  }

  return (
    <div className="dashboard-surfaces space-y-4">
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-semibold text-foreground">
              Leave letters
            </h2>
            <Badge tone="warning">{pendingCount} waiting</Badge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 sm:px-5">
          <div className="relative min-w-[200px] flex-1">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by person"
              aria-label="Search by person"
              className="pl-8"
            />
          </div>

          <div className="w-44">
            <SelectField
              label="Filter by leave status"
              value={statusFilter}
              onChange={setStatusFilter}
            >
              <option value="all">All statuses</option>
              <option value="Waiting for checking">Waiting for checking</option>
              <option value="Approved">Approved</option>
              <option value="Declined">Declined</option>
            </SelectField>
          </div>

          <div className="w-48">
            <SelectField
              label="Sort leave letters"
              value={sortBy}
              onChange={setSortBy}
            >
              <option value="newest">Sort: Newest first</option>
              <option value="soonest">Sort: Starting soonest</option>
            </SelectField>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-line bg-elev/30 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2.5">Person</th>
                <th className="px-4 py-2.5">Message</th>
                <th className="px-4 py-2.5">Dates</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Submitted</th>
                <th className="px-4 py-2.5 text-center">Review</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filteredLetters.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-10 text-center text-sm text-muted-foreground"
                  >
                    No leave requests yet.
                  </td>
                </tr>
              ) : (
                filteredLetters.map((letter) => (
                  <tr key={letter.id} className="hover:bg-elev/20">
                    <td className="px-4 py-3 font-medium text-foreground">
                      <div className="flex items-center gap-2.5">
                        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-elev text-[11px] font-semibold">
                          {getInitials(letter.crewName || "Unknown")}
                        </span>
                        <span>{letter.crewName || "Unknown crew"}</span>
                      </div>
                    </td>
                    <td className="max-w-xs truncate px-4 py-3 text-muted-foreground">
                      {letter.message}
                    </td>
                    <td className="px-4 py-3 text-xs text-foreground">
                      <div>
                        {formatManilaShortDate(
                          letter.startDate ?? letter.requestedStart,
                        )}{" "}
                        –{" "}
                        {formatManilaShortDate(
                          letter.endDate ?? letter.requestedEnd,
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {(() => {
                          const start =
                            letter.startDate ?? letter.requestedStart
                          const end = letter.endDate ?? letter.requestedEnd
                          const count = Math.max(
                            1,
                            inclusiveManilaDays(start, end),
                          )
                          const adjusted =
                            start !== letter.requestedStart ||
                            end !== letter.requestedEnd
                          return `${count} ${count === 1 ? "day" : "days"}${
                            adjusted ? " · Adjusted" : ""
                          }`
                        })()}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        tone={
                          letter.status === "Approved"
                            ? "success"
                            : letter.status === "Declined"
                              ? "danger"
                              : "warning"
                        }
                      >
                        {letter.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">
                      {typeof letter.submittedAt === "string" && letter.submittedAt
                        ? formatManilaShortDate(letter.submittedAt.slice(0, 10))
                        : "—"}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <Button
                        variant="outline"
                        className="h-8 px-3 text-xs"
                        onClick={() => setReviewId(letter.id)}
                      >
                        Review
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Drawer
        open={activeLetter !== null}
        collapseSidebar={false}
        onClose={() => {
          setPhotoPreview(null)
          setReviewId(null)
        }}
        title="Leave letter"
        headerClassName="pb-3"
        bodyClassName="pt-0 pb-5"
        footerClassName="border-t border-line pt-4"
        footer={
          isPending ? (
            <div className="flex w-full items-center justify-end gap-2">
              <Button
                variant="danger"
                disabled={submitting || !actor || Boolean(declineError)}
                onClick={() => handleDecision("Declined")}
              >
                Decline
              </Button>
              <Button
                variant="solid"
                disabled={
                  submitting ||
                  !actor ||
                  Boolean(dateError) ||
                  !crewResolution?.resolved
                }
                onClick={() => handleDecision("Approved")}
              >
                Approve
              </Button>
            </div>
          ) : (
            <div className="flex w-full justify-end">
              <Button variant="outline" onClick={() => setReviewId(null)}>
                Close
              </Button>
            </div>
          )
        }
      >
        {activeLetter && (
          <div className="space-y-4">
            {/* Summary card */}
            <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-elev/40 px-3.5 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-card text-xs font-semibold text-foreground ring-1 ring-inset ring-line">
                  {getInitials(activeLetter.crewName || "Unknown")}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {activeLetter.crewName || "Unknown crew"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {typeof activeLetter.submittedAt === "string" &&
                    Number.isFinite(Date.parse(activeLetter.submittedAt))
                      ? fmtDateTime(Date.parse(activeLetter.submittedAt))
                      : "Submission time unavailable"}
                  </p>
                </div>
              </div>
              <Badge
                tone={
                  activeLetter.status === "Approved"
                    ? "success"
                    : activeLetter.status === "Declined"
                      ? "danger"
                      : "warning"
                }
              >
                {activeLetter.status === "Waiting for checking"
                  ? "Pending review"
                  : activeLetter.status}
              </Badge>
            </div>

            <div className="space-y-4 border-t border-line pt-4">
              {isPending && crewResolution && !crewResolution.resolved && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-foreground"
                >
                  <p className="font-semibold text-rose-400">
                    Crew account not linked
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    Link a verified Ground Crew account to approve. You can still
                    decline with a reason.
                  </p>
                </div>
              )}

              {/* Message */}
              <section className="space-y-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Message
                </h3>
                <div className="rounded-lg border border-line bg-elev/40 p-3">
                  <p className="text-sm text-foreground">
                    {activeLetter.message}
                  </p>
                  {Boolean(activeLetter.photoUrls?.length) && (
                    <div className="mt-3 space-y-3">
                      {activeLetter.photoUrls?.map((src, index) => (
                        <button
                          type="button"
                          key={index}
                          aria-label={`View leave letter attachment ${index + 1}`}
                          onClick={() => setPhotoPreview({ letterId: activeLetter.id, index })}
                          className="block max-w-full cursor-zoom-in rounded-md border border-line focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <img
                            src={src}
                            alt=""
                            className="block max-h-56 max-w-full rounded-md object-contain"
                            loading="lazy"
                          />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              {/* Requested dates */}
              <section className="space-y-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Requested dates
                </h3>
                <div className="flex items-center gap-2.5 rounded-lg border border-line bg-elev/40 px-3 py-2.5 text-sm">
                  <CalendarDays
                    size={15}
                    className="shrink-0 text-muted-foreground"
                  />
                  <span className="font-medium text-foreground">
                    {formatManilaShortDate(activeLetter.requestedStart)} –{" "}
                    {formatManilaShortDate(activeLetter.requestedEnd)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    ·{" "}
                    {(() => {
                      const count = Math.max(
                        1,
                        inclusiveManilaDays(
                          activeLetter.requestedStart,
                          activeLetter.requestedEnd,
                        ),
                      )
                      return `${count} ${count === 1 ? "day" : "days"}`
                    })()}
                  </span>
                </div>
              </section>

              {/* Leave dates (editable for pending, saved for decided) */}
              <section className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Leave dates
                </h3>
                {isPending ? (
                  <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label
                          htmlFor="leave-from-date"
                          className="block text-xs font-medium text-foreground"
                        >
                          From
                        </label>
                        <DatePicker
                          id="leave-from-date"
                          aria-label="From"
                          value={fromDate}
                          today={todayKey}
                          onChange={(val) => setFromDate(val)}
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="leave-to-date"
                          className="block text-xs font-medium text-foreground"
                        >
                          To
                        </label>
                        <DatePicker
                          id="leave-to-date"
                          aria-label="To"
                          value={toDate}
                          min={fromDate || undefined}
                          today={todayKey}
                          onChange={(val) => setToDate(val)}
                        />
                      </div>
                    </div>
                    <p
                      className={
                        dateError
                          ? "text-xs text-rose-400"
                          : "text-xs text-muted-foreground"
                      }
                      aria-live="polite"
                    >
                      {datesValid
                        ? `${durationDays} ${durationDays === 1 ? "day" : "days"}`
                        : dateError}
                    </p>
                    {hasBothDates &&
                      (fromDate !== activeLetter.requestedStart ||
                        toDate !== activeLetter.requestedEnd) && (
                        <p className="text-xs text-amber-500 dark:text-amber-300">
                          Different from the requested dates.
                        </p>
                      )}
                  </>
                ) : (
                  <div className="rounded-lg border border-line bg-elev/40 px-3 py-2.5">
                    <p className="text-sm font-medium text-foreground">
                      {formatManilaShortDate(effectiveStart)} –{" "}
                      {formatManilaShortDate(effectiveEnd)}
                      <span className="ml-2 text-xs font-normal text-muted-foreground">
                        · {durationDays} {durationDays === 1 ? "day" : "days"}
                      </span>
                    </p>
                    {(effectiveStart !== activeLetter.requestedStart ||
                      effectiveEnd !== activeLetter.requestedEnd) && (
                      <p className="mt-1 text-xs text-amber-500 dark:text-amber-300">
                        Different from the requested dates.
                      </p>
                    )}
                  </div>
                )}
              </section>

              {/* Assigned tasks preview */}
              <section className="space-y-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Assigned tasks
                </h3>
                {!hasBothDates ? (
                  <p className="text-xs text-muted-foreground">
                    Set the leave dates to see the assigned tasks.
                  </p>
                ) : !datesValid ? (
                  <p className="text-xs text-muted-foreground">
                    Choose a valid date range to inspect conflicting assignments.
                  </p>
                ) : overlappingBookings.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No tasks on these dates.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {overlappingBookings.map((b, i) => (
                      <div
                        key={`${b.eventId}-${i}`}
                        className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs"
                      >
                        <p className="font-medium text-foreground">
                          {b.eventTitle}
                        </p>
                        <p className="text-muted-foreground">
                          {b.roleLabel} · {formatManilaShortDate(b.startDate)}
                          {b.endDate !== b.startDate
                            ? ` – ${formatManilaShortDate(b.endDate)}`
                            : ""}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Decision note or saved Decision details */}
              {isPending ? (
                <section className="space-y-1.5">
                  <label
                    htmlFor="leave-decision-note"
                    className="block text-xs font-medium text-foreground"
                  >
                    Decision note{" "}
                    <span className="font-normal text-muted-foreground">
                      (required to decline)
                    </span>
                  </label>
                  <textarea
                    id="leave-decision-note"
                    rows={3}
                    maxLength={240}
                    value={decisionNote}
                    onChange={(e) => setDecisionNote(e.target.value)}
                    placeholder="Add a note for the crew member"
                    className={textareaCls}
                  />
                </section>
              ) : (
                <section className="space-y-1.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Decision
                  </h3>
                  <div className="rounded-lg border border-line bg-elev/40 p-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`size-2 shrink-0 rounded-full ${
                          activeLetter.status === "Approved"
                            ? "bg-emerald-400"
                            : activeLetter.status === "Declined"
                              ? "bg-rose-400"
                              : "bg-amber-400"
                        }`}
                        aria-hidden
                      />
                      <span className="text-xs font-semibold text-foreground">
                        {activeLetter.status}
                      </span>
                      {activeLetter.decidedAt && Number.isFinite(Date.parse(activeLetter.decidedAt)) && (
                        <span className="text-xs text-muted-foreground">
                          ·{" "}
                          {new Date(Date.parse(activeLetter.decidedAt)).toLocaleString([], {
                            year: "numeric",
                            month: "short",
                            day: "numeric",
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </span>
                      )}
                    </div>
                    {activeLetter.decidedByName && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Reviewed by {activeLetter.decidedByName}
                      </p>
                    )}
                    {activeLetter.decisionNote && (
                      <p className="mt-2.5 border-t border-line pt-2.5 text-xs text-foreground">
                        {activeLetter.decisionNote}
                      </p>
                    )}
                  </div>
                </section>
              )}
            </div>
          </div>
        )}
      </Drawer>
      {photoPreview && previewPhotos?.[photoPreview.index] && (
        <FullscreenPhotoViewer
          photos={previewPhotos}
          label="Leave letter attachment"
          downloadPrefix="leave-attachment"
          index={photoPreview.index}
          onIndexChange={(index) => setPhotoPreview({ ...photoPreview, index })}
          onClose={() => setPhotoPreview(null)}
        />
      )}
    </div>
  )
}
