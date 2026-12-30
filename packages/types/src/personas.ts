import type { ActorSummary, WrittenBy } from './actors'
import type { Accent } from './profiles'

export type OwnerVisibleTo = 'members' | 'moderators'

/** `Persona`: a persona's card, as the viewer sees it. */
export type Persona = {
  actor: ActorSummary
  bio: string | null
  accent: Accent
  group: { slug: string; handle: string; name: string }
  createdAt: string
  deleted: boolean
  /** Who plays it, when the viewer may know. */
  writtenBy: WrittenBy | null
  /** The owner's choice; null for anyone else. */
  ownerVisibleTo: OwnerVisibleTo | null
  permissions: { edit: boolean }
}

/** What a new persona takes, or a change of one. */
export type PersonaDraft = {
  name: string
  bio: string | null
  avatarMediaId: string | null
  accent: Accent
  ownerVisibleTo: OwnerVisibleTo
}
