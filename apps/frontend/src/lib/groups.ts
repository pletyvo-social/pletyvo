import { api } from './api'
import type { Accent, CoverPattern } from './myProfile'
import type { GroupRole, GroupView, JoinPolicy, MemberView, Membership } from './views'

/*
 * Creating a group, as the backend takes it (apps/backend/src/groups:
 * group.schemas.ts, group-options.ts, instance/local-name.ts).
 */

export const JOIN_POLICIES: readonly JoinPolicy[] = ['open', 'request', 'invite']

export type PostPolicy = GroupView['postPolicy']
export const POST_POLICIES: readonly PostPolicy[] = ['members', 'admins']

/** The backend's MAX_GROUP_NAME_LENGTH, MAX_GROUP_TOPICS and the description's limit. */
export const GROUP_LIMITS = { name: 80, description: 2000, rules: 5000, topics: 5, topicLength: 30, slugMin: 3, slugMax: 30 } as const

/** A slug shares the usernames' pattern (`LOCAL_NAME_PATTERN`). */
export const SLUG_PATTERN = /^[a-z0-9_]{3,30}$/

/** One topic: letters (any script), digits, `_` and `-`, starting with a letter or digit. */
const TOPIC_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,29}$/u

/** A group as it is now, with where the user stands in it. */
export function readGroup(slug: string): Promise<GroupView> {
  return api<GroupView>(`/groups/${encodeURIComponent(slug)}`)
}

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

export function createGroup(group: NewGroup): Promise<GroupView> {
  return api<GroupView>('/groups', { method: 'POST', body: group })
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

export function updateGroup(slug: string, change: GroupChange): Promise<GroupView> {
  return api<GroupView>(`/groups/${encodeURIComponent(slug)}`, { method: 'PATCH', body: change })
}

/** The address that lists groups with one topic. */
export function topicHref(topic: string) {
  return `/groups?tab=find&topic=${encodeURIComponent(topic)}`
}

/** `GET /api/v1/group-topics`: a topic and how many groups have it. */
export type GroupTopic = { topic: string; groups: number }

/** Joins, asks to join or accepts an invitation, as the group allows. */
export function joinGroup(slug: string): Promise<Pick<Membership, 'role' | 'status'>> {
  return api(`/groups/${encodeURIComponent(slug)}/join`, { method: 'POST' })
}

/**
 * Leaves, takes back a request or turns down an invitation. `expect` is the
 * membership the user saw, so a request approved meanwhile isn't left.
 */
export function leaveGroup(slug: string, expect: Exclude<Membership['status'], 'banned'>): Promise<void> {
  return api(`/groups/${encodeURIComponent(slug)}/leave?expect=${expect}`, { method: 'POST' })
}

const memberPath = (slug: string, username: string) =>
  `/groups/${encodeURIComponent(slug)}/members/${encodeURIComponent(username)}`

/**
 * Takes someone off the group's lists: kicks a member (they may join again)
 * or lifts a ban. Moderators and up, of higher rank than the person.
 * `expect` is the status the moderator saw: if it changed meanwhile, nothing
 * is removed (409 `MEMBERSHIP_CHANGED`).
 */
export function removeMember(slug: string, username: string, expect: MemberView['status']): Promise<void> {
  return api(`${memberPath(slug, username)}?expect=${expect}`, { method: 'DELETE' })
}

/** Bans a member: they leave and can't join again until the ban is lifted. */
export function banMember(slug: string, username: string): Promise<MemberView> {
  return api<MemberView>(memberPath(slug, username), { method: 'PATCH', body: { status: 'banned' } })
}

/**
 * Invites someone: a username here, or `@name@server` for a person on
 * another Pletyvo server. Moderators and up. They join by accepting.
 */
export function inviteMember(slug: string, handle: string): Promise<MemberView> {
  return api<MemberView>(`/groups/${encodeURIComponent(slug)}/invitations`, { method: 'POST', body: { handle } })
}

/** Approves a request to join: the person becomes a member. Moderators and up. */
export function approveMember(slug: string, username: string): Promise<MemberView> {
  return api<MemberView>(memberPath(slug, username), { method: 'PATCH', body: { status: 'active' } })
}

const ROLE_RANK: Record<GroupRole, number> = { member: 0, moderator: 1, admin: 2, owner: 3 }

/** Whether someone with `role` may kick or ban someone with `target`: a moderator or up, above them. */
export function outranks(role: GroupRole | null | undefined, target: GroupRole): boolean {
  return !!role && ROLE_RANK[role] >= ROLE_RANK.moderator && ROLE_RANK[role] > ROLE_RANK[target]
}

const ROLES: readonly GroupRole[] = ['member', 'moderator', 'admin', 'owner']

/**
 * The other roles someone with `role` may give a member who has `target`:
 * admins those below their own, owners any, to members below them.
 */
export function rolesToGive(role: GroupRole | null | undefined, target: GroupRole): GroupRole[] {
  if (!role || ROLE_RANK[role] < ROLE_RANK.admin || !outranks(role, target)) return []
  return ROLES.filter((next) => next !== target && (role === 'owner' || ROLE_RANK[next] < ROLE_RANK[role]))
}

/** Gives an active member another role. Admins and owners (`rolesToGive()`). */
export function giveRole(slug: string, username: string, role: GroupRole): Promise<MemberView> {
  return api<MemberView>(memberPath(slug, username), { method: 'PATCH', body: { role } })
}

/** A topic as the backend stores it: trimmed, NFC, lower-case, without a leading `#`. */
export function normalizeTopic(raw: string): string {
  return raw.trim().replace(/^#+/, '').normalize('NFC').toLowerCase()
}

export function isValidTopic(topic: string): boolean {
  return TOPIC_PATTERN.test(topic)
}

// Ukrainian romanisation (the 2010 national standard), simplified: no special
// forms at the start of a word, since a slug is only a suggestion to edit.
const LATIN: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z',
  и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p',
  р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'shch', ь: '', ю: 'iu', я: 'ia', ъ: '', ы: 'y', э: 'e', ё: 'io',
  "'": '', 'ʼ': '', '’': '',
}

/**
 * A slug suggested from the group's name: Cyrillic in Latin letters, anything
 * else that isn't a letter or digit as `_`, cut to the maximum length.
 * `Кіноклуб на Подолі` gives `kinoklub_na_podoli`. Empty when nothing is left.
 */
export function suggestSlug(name: string): string {
  const latin = [...name.normalize('NFC').toLowerCase()]
    .map((char) => LATIN[char] ?? char)
    .join('')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
  return latin
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+/, '')
    .slice(0, GROUP_LIMITS.slugMax)
    .replace(/_+$/, '')
}

/** What a typed slug becomes: lower case, spaces and dashes as `_`, nothing else. */
export function cleanSlug(typed: string): string {
  return typed
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, GROUP_LIMITS.slugMax)
}
