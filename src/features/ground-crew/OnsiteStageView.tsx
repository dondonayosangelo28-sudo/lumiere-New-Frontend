import { useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  FileWarning,
  Lock,
  MapPin,
  ShieldAlert,
  Truck,
  UserCheck,
  Warehouse,
} from 'lucide-react'
import { Badge, Button, Card, Field, Input } from '../../components/ui/ui'
import Modal from '../../components/overlay/Modal'
import { fmtStamp, textareaCls } from '../event-manager/shared'
import {
  advanceDispatchBatchStage,
  confirmOutboundDeparture,
  confirmPostEventPullOut,
  getEventManifestLines,
  getPostEventPullOutReadiness,
  reconcileLegacyReturnTotal,
  recordDirectVenueRentalReceipt,
  recordDirectVenueRentalReturn,
  submitAfterShiftWorkPhoto,
  submitArrivalCheckpoint,
  submitFieldIncidentReport,
  submitFinalLoadingChecklist,
  submitFinalReturnChecklist,
  updateManifestLoadedQuantity,
  updateManifestReturnedQuantity,
  updateTripItemReturnedQuantity,
  useOperationsStore,
  type OpsActor,
} from '../../operations/store'
import type { CheckpointName } from '../../operations/types'
import {
  notifyGroundCrewResult,
  useGroundCrewNotify,
  type EventScopeInfo,
  type OnsiteStageKey,
} from './ground-crew-model'
import { ProofUploadField } from './ReferencePhotos'

const STAGE_META: Record<
  OnsiteStageKey,
  { title: string; subtitle: string; stepNum: number }
> = {
  loading: {
    stepNum: 1,
    title: 'Dispatch Loading',
    subtitle: 'Verify outbound load counts against the manifest, submit final checklist, and confirm departure.',
  },
  arrival: {
    stepNum: 2,
    title: 'Venue Arrival',
    subtitle: 'Confirm arrival at the venue with photo proof, inspect direct rentals, and report field issues.',
  },
  pullout: {
    stepNum: 3,
    title: 'Post-Event Pull-Out',
    subtitle: 'Confirm departure from the venue after venue arrival is recorded and the scheduled event end time has passed. Physical return counts and sign-off happen separately in Warehouse Return Audit.',
  },
  'return-audit': {
    stepNum: 4,
    title: 'Warehouse Return Audit',
    subtitle: 'Confirm Warehouse arrival photo, record physical return counts, and sign off the Final Return Checklist.',
  },
}

export default function OnsiteStageView({
  actor,
  eventScope,
  stage,
  onSelectStage,
  onBack,
}: {
  actor: OpsActor
  eventScope: EventScopeInfo
  stage: OnsiteStageKey
  onSelectStage: (stage: OnsiteStageKey) => void
  onBack: () => void
}) {
  const state = useOperationsStore()
  const notify = useGroundCrewNotify()
  const { order, isOnsiteLead } = eventScope
  const isClosed = Boolean(order.warehouseClosed)
  const manifestLines = getEventManifestLines(state, order.eventId)
  const eventIncidents = state.incidentReports.filter((r) => r.eventId === order.eventId)
  const meta = STAGE_META[stage]

  // Loading & Departure state
  const [checklistNotes, setChecklistNotes] = useState('')
  const [vehiclePlate, setVehiclePlate] = useState(order.outboundDeparture?.vehiclePlate ?? '')
  const [driverName, setDriverName] = useState(order.outboundDeparture?.driverName ?? '')
  const [departureNotes, setDepartureNotes] = useState('')

  // Venue arrival state
  const [venuePhotoUrl, setVenuePhotoUrl] = useState('/event-manager-images/garden.jpg')
  const [venueNotes, setVenueNotes] = useState('')
  const [rentalDelivQty, setRentalDelivQty] = useState<Record<string, number>>({})
  const [rentalDiscNotes, setRentalDiscNotes] = useState<Record<string, string>>({})

  // Post-Event Pull-Out state
  const [pulloutPhotoUrl, setPulloutPhotoUrl] = useState('/event-manager-images/corporate.jpg')
  const [pulloutNotes, setPulloutNotes] = useState('')
  const [handbackQty, setHandbackQty] = useState<Record<string, number>>({})
  const [missingRentalQty, setMissingRentalQty] = useState<Record<string, number>>({})
  const [damagedRentalQty, setDamagedRentalQty] = useState<Record<string, number>>({})
  const [returnRentalNotes, setReturnRentalNotes] = useState<Record<string, string>>({})

  // Warehouse Return Audit state
  const [whPhotoUrl, setWhPhotoUrl] = useState('/event-manager-images/planning.jpg')
  const [whNotes, setWhNotes] = useState('')
  const [returnChecklistNotes, setReturnChecklistNotes] = useState('')

  // Incident modal
  const [issueOpen, setIssueOpen] = useState(false)
  const [incType, setIncType] = useState<'Damage' | 'Missing'>('Damage')
  const [incCheckpoint, setIncCheckpoint] = useState<CheckpointName>(
    stage === 'arrival' ? 'Venue Arrival' : stage === 'return-audit' ? 'Warehouse Arrival' : 'Event Hours',
  )
  const [incItem, setIncItem] = useState('')
  const [incBatchId, setIncBatchId] = useState('')
  const [incQty, setIncQty] = useState(1)
  const [incDesc, setIncDesc] = useState('')
  const [incPhoto, setIncPhoto] = useState('/event-manager-images/christmas.jpg')

  if (!eventScope.hasOnsite) {
    return (
      <Card className="p-6 space-y-4">
        <div className="flex items-center gap-2 text-danger text-sm font-semibold">
          <Lock size={16} aria-hidden />
          <span>Access restricted to onsite crew</span>
        </div>
        <p className="text-sm text-muted-foreground">
          You are assigned to Production on <strong>{order.eventTitle}</strong>, not Onsite operations.
        </p>
        <Button type="button" variant="outline" icon={ArrowLeft} onClick={onBack}>
          Back to Event
        </Button>
      </Card>
    )
  }

  const openIssueModal = (defaultCheckpoint: CheckpointName, defaultType: 'Damage' | 'Missing' = 'Damage') => {
    setIncCheckpoint(defaultCheckpoint)
    setIncType(defaultType)
    setIssueOpen(true)
  }

  const leadLockNotice = !isOnsiteLead && (
    <div className="flex items-start gap-2 rounded-xl border border-line bg-elev/50 px-3.5 py-2.5 text-xs text-muted-foreground">
      <Lock size={14} className="mt-0.5 shrink-0" aria-hidden />
      <span>
        View-only for lead confirmations: Only the assigned Onsite Event Lead (
        <strong className="text-foreground">{order.teamLeadName || 'Unassigned'}</strong>) can confirm checkpoints and submit checklists for this event. Any assigned crew member can report damaged or missing items.
      </span>
    </div>
  )

  const stageTabs: { key: OnsiteStageKey; label: string; done: boolean }[] = [
    { key: 'loading', label: '1. Dispatch Loading', done: eventScope.stageStatus.loadingDone },
    { key: 'arrival', label: '2. Venue Arrival', done: eventScope.stageStatus.arrivalDone },
    { key: 'pullout', label: '3. Post-Event Pull-Out', done: eventScope.stageStatus.pulloutDone },
    { key: 'return-audit', label: '4. Return Audit', done: eventScope.stageStatus.returnChecklistDone },
  ]

  return (
    <div className="gc-page">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft size={14} aria-hidden />
            <span>Back to {order.eventTitle}</span>
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-foreground">{meta.title}</h1>
            <Badge tone={isOnsiteLead ? 'info' : 'neutral'}>
              {isOnsiteLead ? 'Onsite Event Lead' : 'Onsite Crew'}
            </Badge>
            {isClosed && <Badge tone="success">Warehouse Closed</Badge>}
          </div>
          <p className="text-xs text-muted-foreground">{meta.subtitle}</p>
        </div>

        {!isClosed && (
          <Button
            type="button"
            variant="outline"
            icon={FileWarning}
            onClick={() =>
              openIssueModal(
                stage === 'return-audit'
                  ? 'Warehouse Arrival'
                  : stage === 'arrival'
                    ? 'Venue Arrival'
                    : 'Event Hours',
              )
            }
          >
            Report damage / missing
          </Button>
        )}
      </div>

      {/* Stage Switcher */}
      <div className="flex flex-wrap gap-2">
        {stageTabs.map((t) => {
          const active = stage === t.key
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => onSelectStage(t.key)}
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                active
                  ? 'border-fg bg-invert text-invert-fg'
                  : 'border-line bg-panel text-muted-foreground hover:border-fg/30 hover:text-foreground'
              }`}
            >
              {t.done && <CheckCircle2 size={13} className={active ? 'text-invert-fg' : 'text-emerald-500'} aria-hidden />}
              <span>{t.label}</span>
            </button>
          )
        })}
      </div>

      {leadLockNotice}

      {/* STAGE 1: DISPATCH LOADING */}
      {stage === 'loading' && (
        <LoadingStagePanel
          actor={actor}
          order={order}
          manifestLines={manifestLines}
          isOnsiteLead={isOnsiteLead}
          isClosed={isClosed}
          checklistNotes={checklistNotes}
          setChecklistNotes={setChecklistNotes}
          vehiclePlate={vehiclePlate}
          setVehiclePlate={setVehiclePlate}
          driverName={driverName}
          setDriverName={setDriverName}
          departureNotes={departureNotes}
          setDepartureNotes={setDepartureNotes}
          notify={notify}
          onNextStage={() => onSelectStage('arrival')}
        />
      )}

      {/* STAGE 2: VENUE ARRIVAL */}
      {stage === 'arrival' && (
        <Card className="p-5 space-y-5">
          {!eventScope.stageStatus.departedWarehouse && !order.venueArrival && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
              <span>
                Outbound departure has not been confirmed yet. Finish <strong>Dispatch Loading</strong> before confirming Venue Arrival.
              </span>
            </div>
          )}

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-foreground">Confirm Venue Arrival</h2>
              {order.venueArrival ? (
                <Badge tone="success">Confirmed by {order.venueArrival.submittedByName}</Badge>
              ) : (
                <Badge tone="warning">Pending photo confirmation</Badge>
              )}
            </div>

            {order.venueArrival && (
              <div className="flex items-center gap-3 rounded-xl border border-line bg-elev/30 p-3 text-xs">
                <img src={order.venueArrival.photoUrl} alt="Venue arrival proof" className="size-16 rounded-lg object-cover border border-line" />
                <div className="min-w-0">
                  <p className="font-semibold text-foreground">
                    Arrived at {order.venue} · {fmtStamp(order.venueArrival.submittedAt)}
                  </p>
                  <p className="text-muted-foreground">{order.venueArrival.notes}</p>
                </div>
              </div>
            )}

            <ProofUploadField
              label="Mandatory Venue Arrival photo"
              value={venuePhotoUrl}
              disabled={isClosed || !isOnsiteLead}
              allowClear={isOnsiteLead}
              onChange={setVenuePhotoUrl}
            />

            <Field label="Venue arrival notes">
              <Input
                value={venueNotes}
                disabled={isClosed || !isOnsiteLead}
                onChange={(e) => setVenueNotes(e.target.value)}
                placeholder="e.g. Service gate entry verified; unloading at main ballroom."
              />
            </Field>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                icon={MapPin}
                disabled={isClosed || !isOnsiteLead}
                onClick={() => {
                  const res = submitArrivalCheckpoint(actor, {
                    eventId: order.eventId,
                    checkpoint: 'Venue Arrival',
                    photoUrl: venuePhotoUrl,
                    notes: venueNotes,
                  })
                  notifyGroundCrewResult(notify, res, 'Arrived at Venue confirmed.')
                }}
              >
                Confirm Arrived at Venue
              </Button>
              {order.venueArrival && (
                <Button type="button" variant="outline" onClick={() => onSelectStage('pullout')}>
                  Next: Post-Event Pull-Out
                </Button>
              )}
            </div>
          </div>

          {/* Direct-to-venue rentals receipt */}
          <div className="border-t border-line pt-5 space-y-3">
            <h3 className="text-sm font-semibold text-foreground">Direct-to-Venue Rental Deliveries</h3>
            {order.rentals.length === 0 ? (
              <p className="text-xs text-muted-foreground">No supplier rentals linked to this event.</p>
            ) : (
              <div className="space-y-3">
                {order.rentals.map((r) => {
                  const delivVal = rentalDelivQty[r.id] ?? r.ApprovedRequestedQty
                  const discVal = rentalDiscNotes[r.id] ?? ''
                  return (
                    <div key={r.id} className="rounded-xl border border-line bg-elev/25 p-3.5 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-semibold text-foreground">{r.vendorName} — {r.itemName}</p>
                          <p className="text-muted-foreground">Requested: {r.ApprovedRequestedQty} · {r.confirmationStatus}</p>
                        </div>
                        {r.venueReceipt ? (
                          <Badge tone={r.venueReceipt.hasDiscrepancy ? 'danger' : 'success'}>
                            Verified {r.venueReceipt.deliveredQty}/{r.ApprovedRequestedQty}
                          </Badge>
                        ) : (
                          <Badge tone="warning">Pending receipt check</Badge>
                        )}
                      </div>
                      <div className="grid gap-2 sm:grid-cols-[120px_minmax(0,1fr)_auto] items-end">
                        <Field label="Delivered qty">
                          <Input
                            type="number"
                            min={0}
                            disabled={isClosed || !isOnsiteLead}
                            value={delivVal}
                            onChange={(e) => setRentalDelivQty((p) => ({ ...p, [r.id]: Math.max(0, Number(e.target.value) || 0) }))}
                          />
                        </Field>
                        <Field label="Condition / discrepancy notes">
                          <Input
                            disabled={isClosed || !isOnsiteLead}
                            value={discVal}
                            onChange={(e) => setRentalDiscNotes((p) => ({ ...p, [r.id]: e.target.value }))}
                            placeholder="Complete or describe shortage/damage…"
                          />
                        </Field>
                        <Button
                          type="button"
                          variant="outline"
                          icon={UserCheck}
                          disabled={isClosed || !isOnsiteLead}
                          onClick={() => {
                            const res = recordDirectVenueRentalReceipt(actor, {
                              eventId: order.eventId,
                              rentalId: r.id,
                              deliveredQty: delivVal,
                              discrepancyNotes: discVal,
                            })
                            notifyGroundCrewResult(notify, res, `Verified venue rental receipt for ${r.vendorName}.`)
                          }}
                        >
                          Verify receipt
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </Card>
      )}

      {/* STAGE 3: POST-EVENT PULL-OUT (SEPARATE FROM WAREHOUSE RETURN AUDIT) */}
      {stage === 'pullout' && (() => {
        const pullOutReadiness = getPostEventPullOutReadiness(order)
        const canSubmitPullOut =
          !isClosed &&
          isOnsiteLead &&
          !order.postEventPullOut &&
          pullOutReadiness.canConfirmPullOut

        return (
        <Card className="p-5 space-y-5">
          <div className="rounded-xl border border-line bg-elev/30 px-3.5 py-2.5 text-xs text-muted-foreground">
            <strong className="text-foreground">Post-Event Pull-Out vs. Warehouse Return Audit:</strong> Use Pull-Out to confirm departure from the venue once venue arrival is recorded and the scheduled event end time has passed. Record physical return counts and sign-off separately in <strong>4. Warehouse Return Audit</strong>.
          </div>

          {!order.postEventPullOut && !pullOutReadiness.canConfirmPullOut && pullOutReadiness.blockReason && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
              <div className="space-y-1">
                <p className="font-semibold">{pullOutReadiness.blockReason}</p>
                <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                  <li>
                    Venue arrival: {pullOutReadiness.venueArrivalRecorded ? 'Recorded' : 'Pending confirmation'}
                  </li>
                  <li>
                    Scheduled event end ({fmtStamp(order.endDateTime)}):{' '}
                    {pullOutReadiness.eventEndPassed ? 'Passed' : 'Not yet reached'}
                  </li>
                </ul>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-foreground">Venue Departure Pull-Out Sign-Off</h2>
              <p className="text-xs text-muted-foreground">Confirm departure from {order.venue}.</p>
            </div>
            {order.postEventPullOut ? (
              <Badge tone="success">Pull-Out Confirmed by {order.postEventPullOut.confirmedByName}</Badge>
            ) : !pullOutReadiness.canConfirmPullOut ? (
              <Badge tone="neutral">Locked until eligible</Badge>
            ) : (
              <Badge tone="warning">Pending Pull-Out</Badge>
            )}
          </div>

          {order.postEventPullOut && (
            <div className="rounded-xl border border-line bg-elev/30 p-3 text-xs space-y-1">
              <p className="font-semibold text-foreground">
                Confirmed at {fmtStamp(order.postEventPullOut.confirmedAt)}
              </p>
              <p className="text-muted-foreground">{order.postEventPullOut.notes}</p>
            </div>
          )}

          <ProofUploadField
            label="Venue departure photo (optional)"
            value={pulloutPhotoUrl}
            disabled={isClosed}
            allowClear
            onChange={setPulloutPhotoUrl}
          />

          <Field label="Pull-out departure notes">
            <Input
              value={pulloutNotes}
              disabled={isClosed}
              onChange={(e) => setPulloutNotes(e.target.value)}
              placeholder="e.g. Return vehicle and crew departed venue."
            />
          </Field>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              icon={Camera}
              disabled={isClosed}
              onClick={() => {
                const res = submitAfterShiftWorkPhoto(actor, {
                  eventId: order.eventId,
                  shiftLabel: 'Post-Event Pull-Out — Venue Departure',
                  photoUrl: pulloutPhotoUrl,
                  caption: pulloutNotes || 'Post-event pull-out departure documentation.',
                  isFabricationWork: false,
                })
                notifyGroundCrewResult(notify, res, 'Pull-out photo saved.')
              }}
            >
              Save pull-out photo
            </Button>
            <Button
              type="button"
              icon={CheckCircle2}
              disabled={!canSubmitPullOut}
              onClick={() => {
                const res = confirmPostEventPullOut(actor, order.eventId, {
                  notes: pulloutNotes,
                  photoUrl: pulloutPhotoUrl,
                })
                notifyGroundCrewResult(
                  notify,
                  res,
                  res.ok && res.alreadyConfirmed
                    ? 'Post-Event Pull-Out was already confirmed.'
                    : 'Post-Event Pull-Out departure confirmed.',
                )
              }}
            >
              Confirm Post-Event Pull-Out
            </Button>
            {order.postEventPullOut && (
              <Button type="button" variant="outline" onClick={() => onSelectStage('return-audit')}>
                Next: Warehouse Return Audit
              </Button>
            )}
          </div>

          {/* Dispatch Return Trips Transition (Delivered -> Return loading -> Return in transit) */}
          {(order.dispatchBatches ?? []).some((b) => !b.deletedAt && ['Delivered', 'Return loading'].includes(b.stage)) && (
            <div className="border-t border-line pt-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-foreground">Outbound Trips Leaving Venue</h3>
              {(order.dispatchBatches ?? [])
                .filter((b) => !b.deletedAt && ['Delivered', 'Return loading'].includes(b.stage))
                .map((trip) => (
                  <div key={trip.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line p-3 text-xs">
                    <div>
                      <p className="font-semibold text-foreground">{trip.id} · {trip.vehicleType} ({trip.plateNumber})</p>
                      <p className="text-muted-foreground">Stage: {trip.stage} · {trip.items.length} manifest lines</p>
                    </div>
                    <div className="flex gap-2">
                      {trip.stage === 'Delivered' && (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={isClosed || !isOnsiteLead || !pullOutReadiness.canConfirmPullOut}
                          onClick={() => {
                            const res = advanceDispatchBatchStage(actor, {
                              eventId: order.eventId,
                              batchId: trip.id,
                              nextStage: 'Return loading',
                            })
                            notifyGroundCrewResult(notify, res, `Trip ${trip.id} entered Return loading.`)
                          }}
                        >
                          Start Return Loading
                        </Button>
                      )}
                      {trip.stage === 'Return loading' && (
                        <Button
                          type="button"
                          disabled={isClosed || !isOnsiteLead || !pullOutReadiness.canConfirmPullOut}
                          onClick={() => {
                            const res = advanceDispatchBatchStage(actor, {
                              eventId: order.eventId,
                              batchId: trip.id,
                              nextStage: 'Return in transit',
                            })
                            notifyGroundCrewResult(notify, res, `Trip ${trip.id} departed venue (Return in transit).`)
                          }}
                        >
                          Confirm Return In Transit
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          )}

          {/* Direct-to-Venue Rental Supplier Handback */}
          {order.rentals.length > 0 && (
            <div className="border-t border-line pt-4 space-y-3">
              <h3 className="text-sm font-semibold text-foreground">Rental Handback to Suppliers at Pull-Out</h3>
              {order.rentals.map((r) => {
                const baseQty = r.venueReceipt?.deliveredQty ?? r.ApprovedRequestedQty
                const hbVal = handbackQty[r.id] ?? r.supplierReturn?.handedBackQty ?? baseQty
                const misVal = missingRentalQty[r.id] ?? r.supplierReturn?.missingQty ?? 0
                const dmgVal = damagedRentalQty[r.id] ?? r.supplierReturn?.damagedQty ?? 0
                const notesVal = returnRentalNotes[r.id] ?? r.supplierReturn?.discrepancyNotes ?? ''
                return (
                  <div key={r.id} className="rounded-xl border border-line bg-elev/25 p-3.5 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">{r.vendorName} — {r.itemName} (Delivered: {baseQty})</span>
                      <Badge tone={r.supplierReturn ? (r.supplierReturn.hasDiscrepancy ? 'danger' : 'success') : 'warning'}>
                        {r.supplierReturn ? `Handback verified (${r.supplierReturn.verifiedByName})` : 'Pending handback'}
                      </Badge>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-4">
                      <Field label="Handed back">
                        <Input type="number" min={0} disabled={isClosed || !isOnsiteLead} value={hbVal} onChange={(e) => setHandbackQty((p) => ({ ...p, [r.id]: Math.max(0, Number(e.target.value) || 0) }))} />
                      </Field>
                      <Field label="Missing">
                        <Input type="number" min={0} disabled={isClosed || !isOnsiteLead} value={misVal} onChange={(e) => setMissingRentalQty((p) => ({ ...p, [r.id]: Math.max(0, Number(e.target.value) || 0) }))} />
                      </Field>
                      <Field label="Damaged">
                        <Input type="number" min={0} disabled={isClosed || !isOnsiteLead} value={dmgVal} onChange={(e) => setDamagedRentalQty((p) => ({ ...p, [r.id]: Math.max(0, Number(e.target.value) || 0) }))} />
                      </Field>
                      <Field label="Handback notes">
                        <Input disabled={isClosed || !isOnsiteLead} value={notesVal} onChange={(e) => setReturnRentalNotes((p) => ({ ...p, [r.id]: e.target.value }))} placeholder="Condition / notes…" />
                      </Field>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      icon={UserCheck}
                      disabled={isClosed || !isOnsiteLead}
                      onClick={() => {
                        const res = recordDirectVenueRentalReturn(actor, {
                          eventId: order.eventId,
                          rentalId: r.id,
                          handedBackQty: hbVal,
                          missingQty: misVal,
                          damagedQty: dmgVal,
                          discrepancyNotes: notesVal,
                        })
                        notifyGroundCrewResult(notify, res, `Recorded supplier return confirmation for ${r.vendorName}.`)
                      }}
                    >
                      Confirm Rental Handback
                    </Button>
                  </div>
                )
              })}
            </div>
          )}
        </Card>
        )
      })()}

      {/* STAGE 4: WAREHOUSE RETURN AUDIT */}
      {stage === 'return-audit' && (
        <ReturnAuditPanel
          actor={actor}
          order={order}
          manifestLines={manifestLines}
          isOnsiteLead={isOnsiteLead}
          isClosed={isClosed}
          whPhotoUrl={whPhotoUrl}
          setWhPhotoUrl={setWhPhotoUrl}
          whNotes={whNotes}
          setWhNotes={setWhNotes}
          returnChecklistNotes={returnChecklistNotes}
          setReturnChecklistNotes={setReturnChecklistNotes}
          notify={notify}
        />
      )}

      {/* Event Incident History (resolved in Warehouse Damage & Missing) */}
      <Card className="p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">Reported Damage &amp; Missing Items ({eventIncidents.length})</h2>
            <p className="text-xs text-muted-foreground">
              Reports submitted here sync immediately to Warehouse <strong>Damage &amp; Missing</strong> for reconciliation and inventory resolution.
            </p>
          </div>
          {!isClosed && (
            <Button
              type="button"
              variant="outline"
              icon={FileWarning}
              onClick={() => openIssueModal(stage === 'return-audit' ? 'Warehouse Arrival' : 'Event Hours')}
            >
              File report
            </Button>
          )}
        </div>

        {eventIncidents.length === 0 ? (
          <p className="text-xs text-muted-foreground">No damage or missing-item reports recorded on this event.</p>
        ) : (
          <div className="space-y-2">
            {eventIncidents.map((inc) => (
              <div key={inc.id} className="rounded-xl border border-line bg-elev/25 p-3 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    {inc.reportType} · {inc.itemName} (Qty {inc.quantity})
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Badge tone="neutral">{inc.checkpoint}</Badge>
                    <Badge tone={inc.resolutionStatus === 'Resolved' ? 'success' : 'warning'}>
                      {inc.resolutionStatus === 'Resolved' ? `Resolved (${inc.resolutionType})` : 'Pending Warehouse Review'}
                    </Badge>
                  </div>
                </div>
                <p className="text-muted-foreground">{inc.description}</p>
                {inc.resolutionNotes && (
                  <p className="text-emerald-700 dark:text-emerald-400">
                    Warehouse resolution ({inc.resolvedByName}): {inc.resolutionNotes}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Report Issue Modal */}
      <Modal open={issueOpen} onClose={() => setIssueOpen(false)} title="Report damaged or missing item" panelClassName="max-w-lg">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Report type">
              <select
                aria-label="Report type"
                className="h-10 w-full rounded-md border border-line bg-elev px-3 text-sm text-foreground"
                value={incType}
                onChange={(e) => setIncType(e.target.value as 'Damage' | 'Missing')}
              >
                <option value="Damage">Damage Report</option>
                <option value="Missing">Missing Item Report</option>
              </select>
            </Field>
            <Field label="Checkpoint">
              <select
                aria-label="Incident checkpoint"
                className="h-10 w-full rounded-md border border-line bg-elev px-3 text-sm text-foreground"
                value={incCheckpoint}
                onChange={(e) => setIncCheckpoint(e.target.value as CheckpointName)}
              >
                <option value="Venue Arrival">Venue Arrival</option>
                <option value="Event Hours">Event Hours</option>
                <option value="Warehouse Arrival">Warehouse Arrival</option>
              </select>
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Affected asset">
              <select
                aria-label="Affected asset"
                className="h-10 w-full rounded-md border border-line bg-elev px-3 text-sm text-foreground"
                value={incItem}
                onChange={(e) => setIncItem(e.target.value)}
              >
                <option value="">Select manifest item…</option>
                {manifestLines.map((l) => (
                  <option key={l.lineId} value={`${l.code}|${l.name}`}>
                    {l.name} ({l.code})
                  </option>
                ))}
                {order.rentals.map((r) => (
                  <option key={r.id} value={`${r.id}|${r.itemName}`}>
                    Rental: {r.itemName} ({r.vendorName})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Affected quantity">
              <Input
                aria-label="Affected quantity"
                type="number"
                min={1}
                value={incQty}
                onChange={(e) => setIncQty(Math.max(1, Number(e.target.value) || 1))}
              />
            </Field>
          </div>

          {(order.dispatchBatches ?? []).some((b) => !b.deletedAt && b.stage !== 'Cancelled') && (
            <Field label="Dispatch trip (optional)">
              <select
                aria-label="Dispatch trip"
                className="h-10 w-full rounded-md border border-line bg-elev px-3 text-sm text-foreground"
                value={incBatchId}
                onChange={(e) => setIncBatchId(e.target.value)}
              >
                <option value="">All / general event manifest</option>
                {(order.dispatchBatches ?? [])
                  .filter((b) => !b.deletedAt && b.stage !== 'Cancelled')
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.id} · {b.vehicleType} ({b.stage})
                    </option>
                  ))}
              </select>
            </Field>
          )}

          <Field label="Incident details">
            <textarea
              className={textareaCls}
              rows={3}
              value={incDesc}
              onChange={(e) => setIncDesc(e.target.value)}
              placeholder="Describe how the damage or shortage occurred…"
            />
          </Field>

          <ProofUploadField
            label={incType === 'Damage' ? 'Mandatory damage photo' : 'Photo evidence (optional for missing)'}
            value={incPhoto}
            allowClear
            onChange={setIncPhoto}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setIssueOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => {
                if (!incItem) {
                  notify('Select an affected item from the event manifest.')
                  return
                }
                const [itemCode, itemName] = incItem.split('|')
                const res = submitFieldIncidentReport(actor, {
                  eventId: order.eventId,
                  reportType: incType,
                  checkpoint: incCheckpoint,
                  batchId: incBatchId || undefined,
                  itemCode,
                  itemName,
                  quantity: incQty,
                  description: incDesc,
                  photoUrl: incPhoto,
                })
                if (notifyGroundCrewResult(notify, res, `${incType} report submitted to Warehouse Damage & Missing.`)) {
                  setIncDesc('')
                  setIssueOpen(false)
                }
              }}
            >
              Submit report
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}

function LoadingStagePanel({
  actor,
  order,
  manifestLines,
  isOnsiteLead,
  isClosed,
  checklistNotes,
  setChecklistNotes,
  vehiclePlate,
  setVehiclePlate,
  driverName,
  setDriverName,
  departureNotes,
  setDepartureNotes,
  notify,
  onNextStage,
}: {
  actor: OpsActor
  order: EventScopeInfo['order']
  manifestLines: ReturnType<typeof getEventManifestLines>
  isOnsiteLead: boolean
  isClosed: boolean
  checklistNotes: string
  setChecklistNotes: (v: string) => void
  vehiclePlate: string
  setVehiclePlate: (v: string) => void
  driverName: string
  setDriverName: (v: string) => void
  departureNotes: string
  setDepartureNotes: (v: string) => void
  notify: (msg: string) => void
  onNextStage: () => void
}) {
  const isLocked = Boolean(order.outboundDeparture || isClosed)
  const shortfalls = manifestLines.filter((l) => l.loadedQty < l.plannedQty)

  return (
    <div className="space-y-4">
      {manifestLines.length === 0 ? (
        <Card className="p-5 text-xs text-muted-foreground">
          The dispatch manifest will appear once Warehouse releases items for loading.
        </Card>
      ) : shortfalls.length > 0 ? (
        <div role="status" className="flex items-start gap-3 rounded-xl border border-danger/30 bg-danger/[0.06] p-4">
          <ShieldAlert size={18} className="mt-0.5 shrink-0 text-danger" aria-hidden />
          <div>
            <p className="text-sm font-semibold text-danger">Departure blocked</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {shortfalls.length} {shortfalls.length === 1 ? 'item is' : 'items are'} below the planned quantity. Update loaded counts to match before clearing departure.
            </p>
          </div>
        </div>
      ) : (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-4 py-3">
          <Badge tone="success">Counts match the manifest</Badge>
          {order.loadingChecklist && (
            <span className="text-xs text-muted-foreground">
              Checklist submitted by {order.loadingChecklist.submittedByName}
            </span>
          )}
        </div>
      )}

      <Card className="p-5 space-y-4">
        <div className="gc-section-head">
          <div>
            <h2 className="text-base font-semibold text-foreground">Loading Checklist</h2>
            <p className="text-xs text-muted-foreground">Verify physical loaded counts against the event manifest.</p>
          </div>
        </div>

        {manifestLines.length > 0 && (
          <ul className="divide-y divide-line border-y border-line">
            {manifestLines.map((line) => (
              <li
                key={line.lineId}
                className="grid grid-cols-[minmax(0,1fr)_6.5rem] items-center gap-x-3 gap-y-2 py-3 sm:grid-cols-[minmax(0,1fr)_7.5rem_9rem]"
              >
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold text-foreground">{line.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{line.code} · {line.plannedQty} planned</p>
                </div>
                <label className="block min-w-0">
                  <span className="mb-1 block text-[11px] font-medium text-muted-foreground">Loaded</span>
                  <Input
                    aria-label={`Loaded quantity for ${line.name}`}
                    type="number"
                    min={0}
                    max={line.plannedQty}
                    value={line.loadedQty}
                    disabled={isLocked || !isOnsiteLead}
                    onChange={(e) => {
                      const res = updateManifestLoadedQuantity(
                        order.eventId,
                        line.sourceId,
                        Number(e.target.value),
                      )
                      if (!res.ok) notifyGroundCrewResult(notify, res)
                    }}
                    className="tabular-nums"
                  />
                </label>
                <div className="col-span-2 sm:col-span-1 sm:justify-self-end">
                  {isLocked ? (
                    <Badge tone="neutral">Locked</Badge>
                  ) : (
                    <Badge tone={line.shortfallQty > 0 ? 'danger' : 'success'}>
                      {line.shortfallQty > 0 ? `${line.shortfallQty} short` : 'Full qty'}
                    </Badge>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-3 pt-1">
          <Input
            value={checklistNotes}
            disabled={isLocked || !isOnsiteLead}
            onChange={(e) => setChecklistNotes(e.target.value)}
            placeholder="Loading notes (optional)…"
          />
          <Button
            type="button"
            icon={ClipboardCheck}
            disabled={isLocked || !isOnsiteLead}
            onClick={() => {
              const res = submitFinalLoadingChecklist(actor, order.eventId, checklistNotes)
              notifyGroundCrewResult(notify, res, 'Final Loading Checklist submitted.')
            }}
          >
            Submit Final Loading Checklist (Team Lead)
          </Button>
        </div>

        <div className="border-t border-line pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-foreground">Confirm Outbound Departure</h3>
              <p className="text-xs text-muted-foreground">Record truck details and depart Warehouse after checklist submission.</p>
            </div>
            {order.outboundDeparture && (
              <Badge tone="success">
                Departed {fmtStamp(order.outboundDeparture.confirmedAt)}
              </Badge>
            )}
          </div>

          {order.outboundDeparture ? (
            <div className="rounded-xl border border-line bg-elev/30 p-3.5 text-xs space-y-1.5">
              <p className="text-muted-foreground">
                Vehicle: <strong className="text-foreground">{order.outboundDeparture.vehiclePlate}</strong> · Driver:{' '}
                <strong className="text-foreground">{order.outboundDeparture.driverName}</strong>
              </p>
              {order.outboundDeparture.notes && <p className="text-muted-foreground">Notes: {order.outboundDeparture.notes}</p>}
              <Button type="button" variant="outline" onClick={onNextStage}>
                Next: Venue Arrival
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  value={vehiclePlate}
                  disabled={isClosed || !isOnsiteLead}
                  onChange={(e) => setVehiclePlate(e.target.value)}
                  placeholder="Vehicle plate / truck ID"
                />
                <Input
                  value={driverName}
                  disabled={isClosed || !isOnsiteLead}
                  onChange={(e) => setDriverName(e.target.value)}
                  placeholder="Driver name"
                />
              </div>
              <Input
                value={departureNotes}
                disabled={isClosed || !isOnsiteLead}
                onChange={(e) => setDepartureNotes(e.target.value)}
                placeholder="Outbound departure notes (optional)…"
              />
              <Button
                type="button"
                icon={Truck}
                disabled={isClosed || !isOnsiteLead}
                onClick={() => {
                  const res = confirmOutboundDeparture(actor, order.eventId, {
                    vehiclePlate,
                    driverName,
                    notes: departureNotes,
                  })
                  notifyGroundCrewResult(
                    notify,
                    res,
                    res.ok && res.alreadyConfirmed ? 'Outbound departure already confirmed.' : 'Outbound departure confirmed.',
                  )
                }}
              >
                Confirm Outbound Departure
              </Button>
            </div>
          )}
        </div>
      </Card>
    </div>
  )
}

function ReturnAuditPanel({
  actor,
  order,
  manifestLines,
  isOnsiteLead,
  isClosed,
  whPhotoUrl,
  setWhPhotoUrl,
  whNotes,
  setWhNotes,
  returnChecklistNotes,
  setReturnChecklistNotes,
  notify,
}: {
  actor: OpsActor
  order: EventScopeInfo['order']
  manifestLines: ReturnType<typeof getEventManifestLines>
  isOnsiteLead: boolean
  isClosed: boolean
  whPhotoUrl: string
  setWhPhotoUrl: (v: string) => void
  whNotes: string
  setWhNotes: (v: string) => void
  returnChecklistNotes: string
  setReturnChecklistNotes: (v: string) => void
  notify: (msg: string) => void
}) {
  const activeTrips = (order.dispatchBatches ?? []).filter((b) => !b.deletedAt && b.stage !== 'Cancelled')

  return (
    <div className="space-y-4">
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-foreground">Step 1 — Warehouse Arrival Confirmation</h2>
            <p className="text-xs text-muted-foreground">Confirm truck arrival at the Warehouse with photo proof before signing off returns.</p>
          </div>
          {order.warehouseArrival ? (
            <Badge tone="success">Arrived ({order.warehouseArrival.submittedByName})</Badge>
          ) : (
            <Badge tone="warning">Pending Arrival</Badge>
          )}
        </div>

        {order.warehouseArrival && (
          <div className="flex items-center gap-3 rounded-xl border border-line bg-elev/30 p-3 text-xs">
            <img src={order.warehouseArrival.photoUrl} alt="Warehouse arrival proof" className="size-16 rounded-lg object-cover border border-line" />
            <div>
              <p className="font-semibold text-foreground">Confirmed at {fmtStamp(order.warehouseArrival.submittedAt)}</p>
              <p className="text-muted-foreground">{order.warehouseArrival.notes}</p>
            </div>
          </div>
        )}

        <ProofUploadField
          label="Mandatory Warehouse Arrival photo"
          value={whPhotoUrl}
          disabled={isClosed || !isOnsiteLead}
          allowClear={isOnsiteLead}
          onChange={setWhPhotoUrl}
        />

        <Field label="Warehouse Arrival notes">
          <Input
            value={whNotes}
            disabled={isClosed || !isOnsiteLead}
            onChange={(e) => setWhNotes(e.target.value)}
            placeholder="e.g. Return truck docked at Receiving Bay 2."
          />
        </Field>

        <Button
          type="button"
          icon={Warehouse}
          disabled={isClosed || !isOnsiteLead}
          onClick={() => {
            const res = submitArrivalCheckpoint(actor, {
              eventId: order.eventId,
              checkpoint: 'Warehouse Arrival',
              photoUrl: whPhotoUrl,
              notes: whNotes,
            })
            notifyGroundCrewResult(notify, res, 'Arrived at Warehouse confirmed.')
          }}
        >
          Confirm Arrived at Warehouse
        </Button>
      </Card>

      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-foreground">Step 2 — Physical Return Count &amp; Checklist</h2>
            <p className="text-xs text-muted-foreground">
              Count returned items against outbound loaded quantities. Any shortfall automatically files a Missing Item Report for Warehouse reconciliation.
            </p>
          </div>
          {order.returnChecklist ? (
            <Badge tone="success">Submitted ({order.returnChecklist.submittedByName})</Badge>
          ) : (order.returnChecklistHistory?.length ?? 0) > 0 ? (
            <Badge tone="warning">Resubmission required</Badge>
          ) : null}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-line uppercase tracking-wider text-muted-foreground">
                <th className="py-2.5 pr-3">Asset</th>
                <th className="py-2.5 pr-3">Outbound</th>
                <th className="py-2.5 pr-3">Returned Qty</th>
                <th className="py-2.5 pr-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {manifestLines.map((line) => {
                const outbound = line.loadedQty > 0 ? line.loadedQty : line.plannedQty
                const isCounted = Boolean(line.returnCounted)
                const diff = isCounted ? Math.max(0, outbound - line.returnedQty) : outbound
                const lineTrips = activeTrips.filter((b) => b.items.some((i) => i.manifestLineId === line.lineId))
                const tripCountedSum = lineTrips.reduce((s, b) => {
                  const bi = b.items.find((i) => i.manifestLineId === line.lineId)
                  return s + (bi?.returnCounted ? (bi.returnActualQty ?? 0) : 0)
                }, 0)
                const allTripsCounted =
                  lineTrips.length > 0 &&
                  lineTrips.every((b) => b.items.find((i) => i.manifestLineId === line.lineId)?.returnCounted)

                return (
                  <tr key={line.lineId}>
                    <td className="py-3 pr-3">
                      <div className="font-semibold text-foreground">{line.name}</div>
                      <div className="text-muted-foreground">{line.code}</div>
                      {line.legacyReturnUncertain && allTripsCounted && !isClosed && isOnsiteLead && (
                        <Button
                          type="button"
                          variant="outline"
                          className="mt-1 h-7 px-2 text-[11px]"
                          onClick={() => {
                            const res = reconcileLegacyReturnTotal(actor, order.eventId, line.sourceId)
                            notifyGroundCrewResult(notify, res, `Reconciled ${line.name} across trips.`)
                          }}
                        >
                          Sync trip sum ({tripCountedSum})
                        </Button>
                      )}
                    </td>
                    <td className="py-3 pr-3 font-medium tabular-nums text-foreground">{outbound}</td>
                    <td className="py-3 pr-3">
                      <div className="flex items-center gap-1.5">
                        <Input
                          aria-label={`Returned quantity for ${line.name}`}
                          type="number"
                          min={0}
                          max={outbound}
                          disabled={isClosed || !isOnsiteLead}
                          value={isCounted ? line.returnedQty : ''}
                          placeholder="Count…"
                          onChange={(e) => {
                            if (e.target.value === '') return
                            const res = updateManifestReturnedQuantity(
                              order.eventId,
                              line.sourceId,
                              Number(e.target.value),
                            )
                            if (!res.ok) notifyGroundCrewResult(notify, res)
                          }}
                          className="w-24 tabular-nums"
                        />
                        {!isCounted && outbound > 0 && !isClosed && isOnsiteLead && (
                          <Button
                            type="button"
                            variant="outline"
                            className="h-9 px-2 text-[11px]"
                            onClick={() => {
                              const res = updateManifestReturnedQuantity(order.eventId, line.sourceId, 0)
                              if (!res.ok) notifyGroundCrewResult(notify, res)
                            }}
                          >
                            0
                          </Button>
                        )}
                      </div>
                    </td>
                    <td className="py-3 pr-3">
                      {!isCounted ? (
                        <Badge tone="warning">Not counted</Badge>
                      ) : diff > 0 ? (
                        <Badge tone="danger">Short {diff}</Badge>
                      ) : (
                        <Badge tone="success">Complete</Badge>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {/* Per-Trip Return Counts when dispatchBatches exist */}
        {activeTrips.length > 0 && (
          <div className="border-t border-line pt-4 space-y-3">
            <h3 className="text-sm font-semibold text-foreground">Per-Trip Return Counts ({activeTrips.length})</h3>
            {activeTrips.map((trip) => (
              <div key={trip.id} className="rounded-xl border border-line bg-elev/25 p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">{trip.id} · {trip.vehicleType} ({trip.plateNumber})</span>
                  <Badge tone={trip.stage === 'Returned' ? 'success' : 'warning'}>{trip.stage}</Badge>
                </div>
                {trip.items.map((item) => {
                  const plannedRet =
                    trip.direction === 'outbound'
                      ? (item.returnPlannedQty ?? (item.actualQty > 0 ? item.actualQty : item.plannedQty))
                      : item.plannedQty
                  const counted = Boolean(item.returnCounted)
                  const actualRet = item.returnActualQty ?? 0
                  const locked = isClosed || !isOnsiteLead || trip.stage === 'Returned'
                  return (
                    <div key={item.manifestLineId} className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2">
                      <div>
                        <p className="font-medium text-foreground">{item.name}</p>
                        <p className="text-muted-foreground">Expected return: {plannedRet}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Input
                          type="number"
                          min={0}
                          max={plannedRet}
                          disabled={locked}
                          value={counted ? actualRet : ''}
                          placeholder="Count…"
                          onChange={(e) => {
                            if (e.target.value === '') return
                            const res = updateTripItemReturnedQuantity(
                              order.eventId,
                              trip.id,
                              item.manifestLineId,
                              Number(e.target.value),
                            )
                            if (!res.ok) notifyGroundCrewResult(notify, res)
                          }}
                          className="w-24 tabular-nums"
                        />
                        <Badge tone={!counted ? 'warning' : actualRet < plannedRet ? 'danger' : 'success'}>
                          {!counted ? 'Uncounted' : actualRet < plannedRet ? `Short ${plannedRet - actualRet}` : 'OK'}
                        </Badge>
                      </div>
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        )}

        <div className="border-t border-line pt-4 space-y-3">
          <Field label="Final Return Checklist notes">
            <Input
              value={returnChecklistNotes}
              disabled={isClosed || !isOnsiteLead}
              onChange={(e) => setReturnChecklistNotes(e.target.value)}
              placeholder="Summary of post-event returns for Warehouse reconciliation…"
            />
          </Field>
          <Button
            type="button"
            icon={ClipboardCheck}
            disabled={isClosed || !isOnsiteLead}
            onClick={() => {
              const res = submitFinalReturnChecklist(actor, order.eventId, returnChecklistNotes)
              notifyGroundCrewResult(
                notify,
                res,
                res.ok && res.alreadySubmitted
                  ? 'Final Return Checklist was already submitted.'
                  : `Final Return Checklist submitted${res.ok && res.autoCreatedMissingReports > 0 ? ` (${res.autoCreatedMissingReports} Missing report(s) logged)` : ''}.`,
              )
            }}
          >
            Submit Final Return Checklist
          </Button>
        </div>
      </Card>
    </div>
  )
}
