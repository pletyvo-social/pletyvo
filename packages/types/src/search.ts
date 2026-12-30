import type { ActorSummary } from './actors'
import type { Friendship } from './friends'

/** `PersonResult`: someone found by name or by address. */
export type PersonResult = {
  actor: ActorSummary
  friendship: Friendship
  /** On this server. */
  local: boolean
  /** The user themselves. */
  self: boolean
}
