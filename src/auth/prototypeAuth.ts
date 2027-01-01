/* ---------- Development-only helpers for the Prototype tools panel ---------- */
import { getState, resetDemoStateCoordinated, securityPolicy as P, updateCoordinated } from './store'

export const demoAccounts = { eligible: 'eventmanager@demo.com', ineligible: 'Pending Activation and Inactive accounts' }

export const prototypeToolsEnabled =
  (typeof import.meta !== 'undefined' &&
    Boolean(import.meta.env?.DEV || import.meta.env?.VITE_ENABLE_PROTOTYPE_TOOLS === 'true')) ||
  (typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production')

const devOnly = <T,>(fn: () => T, fallback: T) => (prototypeToolsEnabled ? fn() : fallback)
const devOnlyAsync = async <T,>(fn: () => Promise<T>, fallback: T): Promise<T> =>
  prototypeToolsEnabled ? await fn() : fallback

// Newest challenge issued to an eligible account (the one reviewers can actually complete).
const eligibleChallenge = () => [...getState().challenges].filter((c) => c.code).sort((a, b) => b.issuedAt - a.issuedAt)[0]
const latestChallenge = () => eligibleChallenge() ?? getState().challenges.find((c) => c.id === getState().latest.challenge)

export const prototypeAuth = {
  latestInvitationToken: () => devOnly(() => getState().latest.invitation, null),
  currentOtp: () =>
    devOnly(() => {
      const c = eligibleChallenge()
      return c?.code ? { identifier: c.identifier, code: c.code, expiresAt: c.expiresAt, attempts: c.attempts } : null
    }, null),
  expireInvitation: () =>
    devOnlyAsync(async () => {
      const t = getState().latest.invitation
      if (!t || !getState().invitations.some((i) => i.token === t)) return false
      await updateCoordinated((d) => void (d.invitations = d.invitations.map((i) => (i.token === t ? { ...i, expiresAt: Date.now() - 1 } : i))))
      return true
    }, false),
  markInvitationUsed: () =>
    devOnlyAsync(async () => {
      const t = getState().latest.invitation
      if (!t || !getState().invitations.some((i) => i.token === t)) return false
      await updateCoordinated((d) => void (d.invitations = d.invitations.map((i) => (i.token === t ? { ...i, usedAt: Date.now() } : i))))
      return true
    }, false),
  expireOtp: () =>
    devOnlyAsync(async () => {
      const c = latestChallenge()
      if (!c) return false
      await updateCoordinated((d) => void (d.challenges = d.challenges.map((x) => (x.id === c.id ? { ...x, expiresAt: Date.now() - 1 } : x))))
      return true
    }, false),
  exhaustOtpAttempts: () =>
    devOnlyAsync(async () => {
      const c = latestChallenge()
      if (!c) return false
      await updateCoordinated((d) => void (d.challenges = d.challenges.map((x) => (x.id === c.id ? { ...x, attempts: P.otpMaxAttempts } : x))))
      return true
    }, false),
  expireRecoveryAuthorization: () =>
    devOnlyAsync(async () => {
      const t = getState().latest.recovery
      if (!t || !getState().recoveryAuthorizations.some((r) => r.token === t)) return false
      await updateCoordinated((d) => void (d.recoveryAuthorizations = d.recoveryAuthorizations.map((r) => (r.token === t ? { ...r, expiresAt: Date.now() - 1 } : r))))
      return true
    }, false),
  failNextRequest: () =>
    devOnlyAsync(async () => {
      await updateCoordinated((d) => void (d.failNextRequest = true))
      return true
    }, false),
  isFailureArmed: () => getState().failNextRequest,
  reset: () =>
    devOnlyAsync(async () => {
      await resetDemoStateCoordinated()
      return true
    }, false),
}

