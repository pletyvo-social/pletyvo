import type { ActorSummary } from './actors'
import type { Image } from './common'
import type { Accent, CoverPattern } from './profiles'

export type GroupRole = 'member' | 'moderator' | 'admin' | 'owner'

export type JoinPolicy = 'open' | 'request' | 'invite'

/** `Membership`: where the viewer stands with a group. */
export type Membership = {
  role: GroupRole
  status: 'active' | 'pending' | 'invited' | 'banned'
}

/** What a group's card and its page share. */
type GroupBase = {
  slug: string
  handle: string
  name: string
  description: string | null
  topics: string[]
  joinPolicy: JoinPolicy
  counts: { members: number }
  membership: Membership | null
}

/** `GroupSummary`: a group in lists. Its pictures are top-level; a `GroupView` keeps them in `appearance`. */
export type GroupSummary = GroupBase & {
  avatar: Image | null
  accent: Accent
  coverPattern: CoverPattern
  cover: Image | null
}

/** `Group`: a group's page, for the viewer. */
export type GroupView = GroupBase & {
  /** Its actor id: `as` of a post written as the group. */
  id: string
  url: string
  rules: string | null
  postPolicy: 'members' | 'admins'
  /** Whether members may make personas (group profiles) here. */
  personasAllowed: boolean
  /** Whether members who aren't moderators may write as the group too. */
  membersWriteAsGroup: boolean
  /** Whether only moderators and up see who is in the group. */
  membersHidden: boolean
  /** A group of another Pletyvo server whose server didn't answer: shown as last known here. */
  unreachable?: boolean
  /** Out of group search, topics and post search, for anyone but its members. */
  hiddenFromSearch: boolean
  appearance: { accent: Accent; coverPattern: CoverPattern; avatar: Image | null; cover: Image | null }
  counts: { members: number; posts: number }
  /**
   * `writeAsGroup`: moderators and up, or any member when `membersWriteAsGroup`.
   * `seeMembers`: anyone signed in, or moderators and up when `membersHidden`.
   */
  permissions: { edit: boolean; post: boolean; writeAsGroup: boolean; moderate: boolean; seeMembers: boolean }
  createdAt: string
}

/** `GroupMember`. */
export type MemberView = {
  /** The membership; null in the list of a group of another server. */
  id: string | null
  actor: ActorSummary
  role: GroupRole
  status: Membership['status']
  joinedAt: string | null
}

export type PostPolicy = GroupView['postPolicy']

/** `POST /api/v1/groups`. */
export type NewGroup = {
  slug: string
  name: string
  description?: string
  rules?: string
  topics: string[]
  joinPolicy: JoinPolicy
  postPolicy: PostPolicy
  accent: Accent
  coverPattern: CoverPattern
}

/** `PATCH /api/v1/groups/:slug`: only what changes; `null` clears. */
export type GroupChange = Partial<Omit<NewGroup, 'slug' | 'description' | 'rules'>> & {
  description?: string | null
  rules?: string | null
  avatarMediaId?: string | null
  coverMediaId?: string | null
  /** Whether members may make personas (group profiles) there. */
  personasAllowed?: boolean
  /** Whether members who aren't moderators may write as the group too. */
  membersWriteAsGroup?: boolean
  /** Whether only moderators and up see who is in the group. */
  membersHidden?: boolean
  /** Whether the group stays out of group search, topics and post search (for anyone but its members). */
  hiddenFromSearch?: boolean
}

/** `GET /api/v1/group-topics`: a topic and how many groups have it. */
export type GroupTopic = { topic: string; groups: number }
