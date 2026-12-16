import { useState } from 'react'
import {
  ChevronRight,
  Hammer,
  HelpCircle,
  Lock,
  LogOut,
  Settings,
  ShieldCheck,
  UserRound,
} from 'lucide-react'
import { Badge, Button, Card, Field, Input } from '../../components/ui/ui'
import Modal from '../../components/overlay/Modal'
import { PasswordInput, PasswordRequirements, Notice } from '../../components/auth/AuthShell'
import { authMessage } from '../../auth/messages'
import { authService, updateOwnProfile } from '../../auth/mockAuthService'
import { passwordError } from '../../auth/passwordPolicy'
import { accountName, type Account } from '../../auth/store'
import { isAuthError } from '../../auth/types'
import { useNotify as useRawNotify } from '../../components/ui/Notifications'
import { useOperationsStore, type OperationsNavigationContext, type OpsActor } from '../../operations/store'
import { getGroundCrewWorkspaceData } from './ground-crew-model'

export default function ProfileView({
  account,
  actor,
  onNavigate,
  onLogout,
}: {
  account: Account
  actor: OpsActor
  onNavigate: (route: string, ctx?: string | Partial<OperationsNavigationContext>) => void
  onLogout?: () => void
}) {
  const state = useOperationsStore()
  const rawNotify = useRawNotify()
  const { eventScopes, capabilitySummary, myLeaves } = getGroundCrewWorkspaceData(
    state,
    actor.email,
  )

  const [editOpen, setEditOpen] = useState(false)
  const [firstName, setFirstName] = useState(account.firstName)
  const [lastName, setLastName] = useState(account.lastName)
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileErrors, setProfileErrors] = useState<Record<string, string>>({})

  const [pwOpen, setPwOpen] = useState(false)
  const [curPw, setCurPw] = useState('')
  const [nextPw, setNextPw] = useState('')
  const [confPw, setConfPw] = useState('')
  const [pwBusy, setPwBusy] = useState(false)
  const [pwErrors, setPwErrors] = useState<{ cur?: string; next?: string; conf?: string; form?: string }>({})

  const [helpOpen, setHelpOpen] = useState(false)

  const saveProfile = async () => {
    setProfileBusy(true)
    try {
      await updateOwnProfile({ firstName, lastName })
      setProfileErrors({})
      setEditOpen(false)
      rawNotify({ tone: 'success', text: 'Profile updated.' })
    } catch (err) {
      setProfileErrors(isAuthError(err) ? (err.fieldErrors ?? {}) : {})
      rawNotify({ tone: 'error', text: authMessage(err) })
    } finally {
      setProfileBusy(false)
    }
  }

  const savePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    const v = {
      cur: curPw ? undefined : 'Enter your current password.',
      next: passwordError(nextPw) || undefined,
      conf: !confPw ? 'Confirm your new password.' : confPw !== nextPw ? 'Passwords do not match.' : undefined,
    }
    setPwErrors(v)
    if (v.cur || v.next || v.conf) return
    setPwBusy(true)
    try {
      await authService.changePassword({ currentPassword: curPw, password: nextPw })
      setCurPw('')
      setNextPw('')
      setConfPw('')
      setPwErrors({})
      setPwOpen(false)
      rawNotify({ tone: 'success', text: 'Password updated. Other devices were signed out.' })
    } catch (err) {
      const fe = isAuthError(err) ? err.fieldErrors : undefined
      setPwErrors({
        cur: fe?.currentPassword,
        next: fe?.password,
        form: fe?.currentPassword || fe?.password ? undefined : authMessage(err),
      })
    } finally {
      setPwBusy(false)
    }
  }

  return (
    <div className="gc-page">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">Profile</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Signed-in Ground Crew account, real assignment scope, notifications, and settings.
        </p>
      </div>

      {/* Signed-in Account & Scoped Permissions */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <span className="grid size-12 shrink-0 place-items-center rounded-full border border-line bg-elev text-foreground">
              <UserRound size={20} aria-hidden />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-base font-semibold text-foreground">{accountName(account)}</p>
                <Badge tone="neutral">{account.role}</Badge>
                <Badge tone={eventScopes.length > 0 ? 'info' : 'neutral'}>{capabilitySummary.label}</Badge>
              </div>
              <p className="text-xs text-muted-foreground truncate">{account.email}</p>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setFirstName(account.firstName)
              setLastName(account.lastName)
              setProfileErrors({})
              setEditOpen(true)
            }}
          >
            Edit profile
          </Button>
        </div>

        {/* Real Scoped Assignment Breakdown */}
        <div className="border-t border-line pt-4 space-y-2.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Current Event &amp; Job Permissions ({eventScopes.length})
          </p>
          {eventScopes.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No active Production or Onsite assignments are linked to your account yet.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {eventScopes.map((es) => (
                <button
                  key={es.order.eventId}
                  type="button"
                  onClick={() =>
                    onNavigate('module-events', {
                      eventId: es.order.eventId,
                      groundCrewOperation: 'event',
                    })
                  }
                  className="flex items-start justify-between gap-2 rounded-xl border border-line bg-elev/30 p-3 text-left transition-colors hover:border-fg/30"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="truncate text-xs font-semibold text-foreground">{es.order.eventTitle}</p>
                    <div className="flex flex-wrap gap-1">
                      {es.assignedJobs.map((js) => (
                        <Badge key={js.job.id} tone={js.isProductionLead ? 'info' : 'neutral'}>
                          <Hammer size={10} className="mr-1 inline" aria-hidden />
                          {js.job.spec.name}: {js.isProductionLead ? 'Lead' : 'Crew'}
                        </Badge>
                      ))}
                      {es.hasOnsite && (
                        <Badge tone={es.isOnsiteLead ? 'info' : 'neutral'}>
                          <ShieldCheck size={10} className="mr-1 inline" aria-hidden />
                          {es.isOnsiteLead ? 'Onsite Event Lead' : 'Onsite Crew'}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <ChevronRight size={14} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
                </button>
              ))}
            </div>
          )}
        </div>
      </Card>

      {/* Account Links & Quick Actions */}
      <Card className="divide-y divide-line overflow-hidden">
        <button
          type="button"
          onClick={() => setPwOpen(true)}
          className="flex w-full items-center justify-between px-5 py-3.5 text-left text-sm hover:bg-elev/50"
        >
          <span className="flex items-center gap-2.5 font-medium text-foreground">
            <Lock size={16} className="text-muted-foreground" aria-hidden />
            Change password
          </span>
          <ChevronRight size={15} className="text-muted-foreground" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => onNavigate('settings-app')}
          className="flex w-full items-center justify-between px-5 py-3.5 text-left text-sm hover:bg-elev/50"
        >
          <span className="flex items-center gap-2.5 font-medium text-foreground">
            <Settings size={16} className="text-muted-foreground" aria-hidden />
            App settings &amp; accessibility
          </span>
          <ChevronRight size={15} className="text-muted-foreground" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => setHelpOpen(true)}
          className="flex w-full items-center justify-between px-5 py-3.5 text-left text-sm hover:bg-elev/50"
        >
          <span className="flex items-center gap-2.5 font-medium text-foreground">
            <HelpCircle size={16} className="text-muted-foreground" aria-hidden />
            Workflow guide ({myLeaves.length} leave record(s))
          </span>
          <ChevronRight size={15} className="text-muted-foreground" aria-hidden />
        </button>
        {onLogout && (
          <button
            type="button"
            onClick={onLogout}
            className="flex w-full items-center justify-between px-5 py-3.5 text-left text-sm text-danger hover:bg-danger/[0.06]"
          >
            <span className="flex items-center gap-2.5 font-semibold">
              <LogOut size={16} aria-hidden />
              Sign out
            </span>
          </button>
        )}
      </Card>

      {/* Edit Profile Modal */}
      <Modal open={editOpen} onClose={() => setEditOpen(false)} title="Edit profile" panelClassName="max-w-md">
        <div className="space-y-4">
          <Field label="First name">
            <Input value={firstName} disabled={profileBusy} onChange={(e) => setFirstName(e.target.value)} />
            {profileErrors.firstName && <p className="mt-1 text-xs text-danger">{profileErrors.firstName}</p>}
          </Field>
          <Field label="Last name">
            <Input value={lastName} disabled={profileBusy} onChange={(e) => setLastName(e.target.value)} />
            {profileErrors.lastName && <p className="mt-1 text-xs text-danger">{profileErrors.lastName}</p>}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button type="button" disabled={profileBusy} onClick={() => void saveProfile()}>
              {profileBusy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Change Password Modal */}
      <Modal open={pwOpen} onClose={() => setPwOpen(false)} title="Change password" panelClassName="max-w-md">
        <form noValidate onSubmit={savePassword} className="space-y-3">
          <PasswordInput label="Current Password" autoComplete="current-password" value={curPw} onChange={setCurPw} error={pwErrors.cur} disabled={pwBusy} />
          <PasswordInput label="New Password" value={nextPw} onChange={setNextPw} error={pwErrors.next} describedBy="gc-pw-req" disabled={pwBusy} />
          <PasswordInput label="Confirm New Password" value={confPw} onChange={setConfPw} error={pwErrors.conf} disabled={pwBusy} />
          <PasswordRequirements id="gc-pw-req" password={nextPw} confirm={confPw} />
          {pwErrors.form && <Notice tone="error">{pwErrors.form}</Notice>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setPwOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={pwBusy}>{pwBusy ? 'Updating…' : 'Update password'}</Button>
          </div>
        </form>
      </Modal>

      {/* Help Modal */}
      <Modal open={helpOpen} onClose={() => setHelpOpen(false)} title="Ground Crew workflow guide" panelClassName="max-w-lg">
        <div className="space-y-3 text-xs text-muted-foreground">
          <p><strong className="text-foreground">Production Leads &amp; Crew:</strong> Record shift attendance/hours inside each assigned build. Production Team Leads also submit daily group progress reports, finished builds for Warehouse verification, and job attendance rosters.</p>
          <p><strong className="text-foreground">Onsite Event Lead &amp; Crew:</strong> Follow events through Dispatch Loading, Venue Arrival, Post-Event Pull-Out, and separate Warehouse Return Audit. Damage and missing item reports go straight to Warehouse Damage &amp; Missing.</p>
          <p><strong className="text-foreground">Calendar &amp; Leave:</strong> View Asia/Manila shift dates and submit leave requests to Warehouse Crew &amp; Scheduling.</p>
          <div className="flex justify-end pt-2">
            <Button type="button" variant="outline" onClick={() => setHelpOpen(false)}>Close</Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
