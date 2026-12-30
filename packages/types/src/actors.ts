import type { Image } from './common'
import type { Accent } from './profiles'

/** `ActorSummary`: a person, a group or a persona, on posts and in lists. */
export type ActorSummary = {
  id: string
  /** `persona`: someone's profile in one group (a dashed ring, a "group profile" label). */
  type: 'person' | 'group' | 'persona'
  username: string | null
  /** `@username@domain`. */
  handle: string | null
  displayName: string | null
  /** Vouched for by the administrators of their server (this one: remote people are never verified). */
  verified: boolean
  /** The federated address. */
  url: string
  /** Banned on this server: draw the banned picture (`avatar` is null). Absent: not banned. */
  banned?: boolean
  avatar: Image | null
  /** For a persona: the colour of its letter avatar, and whether its owner deleted it. */
  persona: { accent: Accent; deleted: boolean } | null
}

/**
 * `WrittenBy`: the person behind what a persona or the group wrote, for a
 * viewer who may know; `moderators` when only the group's moderators do.
 */
export type WrittenBy = { actor: ActorSummary; visibleTo: 'members' | 'moderators' }
