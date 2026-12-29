import type { AvatarColor } from '../components/Avatar'
import i18n from '../i18n'
import { ACCENT_TOKEN, type Accent, type BirthDateVisibility, type CoverPattern, type ProfileLink, type ProfileSection } from './myProfile'

/*
 * Response bodies of the backend's API (apps/backend/src/**\/*.views.ts),
 * the parts the app reads. Times come as ISO strings.
 */

/** `Image`: an avatar, a cover, a post's picture. */
export type Image = {
  id: string
  url: string
  smallUrl: string
  width: number
  height: number
  blurhash: string | null
  altText: string | null
  /** Set when a post's media is a video: the rest is then its poster. `duration` in seconds. */
  video?: { url: string; duration: number; size: number }
}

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

/** `Profile`: a person's page, as the viewer may see it. */
export type ProfileView = {
  username: string
  handle: string
  url: string
  displayName: string | null
  /** Vouched for by this server's administrators. */
  verified: boolean
  summary: string | null
  links: ProfileLink[]
  location: string | null
  music: string | null
  quote: string | null
  /** Left out when the viewer may not see it. */
  birthDate?: string | null
  /** The owner's choice; the owner only. */
  birthDateVisibility?: BirthDateVisibility
  appearance: {
    accent: Accent
    coverPattern: CoverPattern
    /** Blocks shown, in order. */
    layout: { sections: ProfileSection[] }
    avatar: Image | null
    cover: Image | null
  }
  /** `photos`: in their albums, plus the pictures of their own posts the viewer may read. */
  counts: { posts: number; groups: number; friends: number; photos: number; stickerPacks?: number }
  isOwner: boolean
  /** Banned on this server: a notice in place of the profile; only the name and handle are filled in. */
  banned: boolean
  /** For friends only, and the viewer isn't one: only the name, handle, avatar and `friendship`. */
  friendsOnly?: boolean
  /** The viewer's own profile only: they are one of this server's administrators. */
  admin?: boolean
  /** Where the viewer and this person stand; left out on the viewer's own profile. */
  friendship?: Friendship
  permissions: { post: boolean }
  /**
   * A person of another Pletyvo server whose server didn't answer: only what
   * this server knows of them (name, bio, avatar, maybe the cover), no counts.
   */
  unreachable?: boolean
  /**
   * A person of another server that doesn't answer for its people: only the
   * name, handle, avatar and bio; their full page is at `url`.
   */
  elsewhere?: boolean
}

/**
 * Where the viewer and another person stand: `requested` when the viewer
 * asked, `incoming` when the other person did.
 */
export type Friendship = 'none' | 'friends' | 'requested' | 'incoming'

/** `Friend`: someone in the user's friends or requests. */
export type FriendView = {
  actor: ActorSummary
  friendship: Friendship
  since: string
  /** Friends the user and this person have in common. */
  mutualFriends: number
  /** The words sent with a request still waiting; null otherwise. */
  message: string | null
}

/** `FriendLookup`: someone found by address, before asking them. */
export type FriendLookup = Omit<FriendView, 'since'> & { since: string | null; summary: string | null }

/** `FriendSummary`: counts for tabs and menus, and the servers of friends. */
export type FriendSummary = {
  friends: number
  incoming: number
  outgoing: number
  servers: { domain: string; local: boolean; friends: number }[]
}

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

/** What a notification tells (apps/backend/src/notifications/notification-types.ts). */
export type NotificationType =
  | 'friend_request'
  | 'friend_accepted'
  | 'comment'
  | 'reply'
  | 'like'
  | 'repost'
  | 'mention'
  | 'wall_post'
  | 'group_invite'
  | 'group_join_request'
  | 'group_join_approved'
  | 'reaction'
  | 'post_failed'

/**
 * `Notification`: one line of the list, which may stand for several of one
 * type about one post ("Olena and 3 others liked your post").
 */
export type NotificationView = {
  /** The latest of the group: reading or dismissing it does the group, up to it. */
  id: string
  type: NotificationType
  /** Up to three, the latest first. */
  actors: ActorSummary[]
  /** All of them, the ones not in `actors` too. */
  actorCount: number
  /** The post it is about; for a comment, the post it is on. */
  post: { id: string; excerpt: string; wall: ActorSummary } | null
  /** Set when a comment was liked or reacted to: the line is about it, not about `post`. */
  comment: { id: string; excerpt: string } | null
  group: ActorSummary | null
  /** On friend requests and accepted ones: where the two stand now. */
  friendship: Friendship | null
  /** On a reaction: the emoji of who reacted last, as it is now (null once taken back). */
  emoji: string | null
  /** On `post_failed`: the user's post that is gone, what it said and why (an error code). */
  failedPost?: { text: string | null; reason: string } | null
  read: boolean
  createdAt: string
}

/** A page of a list; pass `nextCursor` as `cursor` for the next one. */
export type Page<T> = { items: T[]; nextCursor: string | null }

/**
 * The name to show: the display name, else the username. A person of
 * another server goes by their address (`@olena@b.example`) where a username
 * would be, and is named by its name part (`olena`), as one here is.
 */
export function actorName(actor: Pick<ActorSummary, 'displayName' | 'username' | 'handle' | 'banned'>): string {
  // Banned: the name goes with the avatar; the handle still says which account it is.
  if (actor.banned) return i18n.t('profile.bannedName')
  const username = actor.username || actor.handle || ''
  return actor.displayName?.trim() || (/^@(.+)@[^@]+$/.exec(username)?.[1] ?? username) || '?'
}

/**
 * A name as one segment of a path: an address of another server stays
 * readable (`@`, and `:` of a port), while what its server allows in a name
 * (`?`, `#`, `%`, `/`) can't end the path or lead to another page.
 */
const segment = (name: string) => encodeURIComponent(name).replace(/%40|%3A/g, decodeURIComponent)

/** A person's page: `/u/:username`, or `/u/@name@server` for a person of another server. */
export function personPath(username: string): string {
  return `/u/${segment(username)}`
}

/** A group's page: `/g/:slug`, or `/g/@name@server` for a group of another server. */
export function groupPath(slug: string): string {
  return `/g/${segment(slug)}`
}

/** Where an actor's page is: a group's, a persona's, the user's own (`/me`), or another person's. */
export function actorPath(actor: Pick<ActorSummary, 'type' | 'username' | 'handle'>, myHandle: string): string {
  // One of another server opens here too, by their full address.
  const elsewhere = !!actor.handle && serverOf(actor.handle) !== serverOf(myHandle)
  const name = (elsewhere ? actor.handle : actor.username) ?? ''
  if (actor.type === 'persona') return `/persona/${segment(name)}`
  if (actor.type === 'group') return groupPath(name)
  if (elsewhere) return personPath(name)
  return actor.handle === myHandle ? '/me' : personPath(name)
}

// Not `header`: an avatar in the header would vanish into it.
const AVATAR_COLORS: AvatarColor[] = ['active', 'neutral', 'badge', 'header-control']

/**
 * A persona deleted with what it wrote: no name is left, so it shows as
 * "Deleted profile", with no picture or link. One deleted without keeps its
 * name with what it wrote.
 */
export function isDeletedPersona(actor: Pick<ActorSummary, 'persona' | 'displayName'>): boolean {
  return actor.persona?.deleted === true && !actor.displayName
}

/** The name a post, a comment or an avatar's letter goes by: "Deleted profile" for such a persona, else `actorName()`. */
export function signedName(actor: Pick<ActorSummary, 'persona' | 'displayName' | 'username' | 'handle' | 'banned'>): string {
  return isDeletedPersona(actor) ? i18n.t('persona.deleted') : actorName(actor)
}

/** How an actor's avatar looks: a group's is square, a persona's ringed, in its own colour; a banned person's is the banned picture. */
export function avatarOf(actor: Pick<ActorSummary, 'id' | 'type' | 'handle' | 'avatar' | 'persona' | 'banned'>) {
  return {
    /** Draw the banned picture (`<Avatar banned>`). */
    banned: actor.banned === true,
    color: actor.persona ? ACCENT_TOKEN[actor.persona.accent] : avatarColorOf(actor.handle ?? actor.id),
    src: actor.avatar?.smallUrl,
    shape: actor.type === 'group' ? ('square' as const) : ('round' as const),
    dashed: actor.type === 'persona',
  }
}

/** A letter avatar's colour: the same for the same handle everywhere. */
export function avatarColorOf(key: string): AvatarColor {
  let hash = 0
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]
}

/** The server part of a handle: `pletyvo.social` of `@olena@pletyvo.social`. */
export function serverOf(handle: string | null | undefined) {
  return handle?.split('@').at(-1)
}

/** The server of `actor`, when `other` is on another one: by the addresses devices check, not by names. */
export function otherServerOf(actor: string, other: string): string | null {
  const { host } = new URL(actor)
  return host === new URL(other).host ? null : host
}
