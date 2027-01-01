import { requireAccountId } from "../../auth/identity"

/** What a Dashboard shortcut asks Event Pitches to open after navigation. */
export type PitchIntent =
  | { kind: "open"; id: string }
  | { kind: "new"; step?: number }
  | { kind: "theme"; themeId: string; step?: number }
  | { kind: "registered-theme"; id: string }

type IntentActor = { accountId?: number | string | null; email?: string | null }

// Held per signed-in account for the single navigation that follows the request.
const pending = new Map<string, PitchIntent>()
const keyOf = (actor: IntentActor) => String(requireAccountId(actor.accountId))

export const requestPitch = (actor: IntentActor, intent: PitchIntent) => {
  pending.set(keyOf(actor), intent)
}
export const peekPitchIntent = (actor: IntentActor) =>
  pending.get(keyOf(actor)) ?? null
export const clearPitchIntent = (actor: IntentActor) => {
  pending.delete(keyOf(actor))
}
