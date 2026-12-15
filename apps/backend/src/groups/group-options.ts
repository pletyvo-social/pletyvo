/**
 * The closed sets a group chooses from. Each list is mirrored by a CHECK in
 * the database: adding a value takes a migration that widens it.
 */

/**
 * How people get in: `open`, anyone joins at once; `request`, a moderator
 * approves each request; `invite`, only people a moderator invited.
 */
export const JOIN_POLICIES = ['open', 'request', 'invite'] as const;
export type JoinPolicy = (typeof JOIN_POLICIES)[number];

/** Who posts on the group's wall: every active member, or admins and owners. */
export const GROUP_POST_POLICIES = ['members', 'admins'] as const;
export type GroupPostPolicy = (typeof GROUP_POST_POLICIES)[number];

/**
 * A member's role, lowest first. Each role can do what the ones before it
 * can: moderators approve requests, invite, ban and delete posts; admins
 * also change the group and give roles below their own; owners give any
 * role, owner included, and can't be removed by anyone else.
 */
export const GROUP_ROLES = ['member', 'moderator', 'admin', 'owner'] as const;
export type GroupRole = (typeof GROUP_ROLES)[number];

/**
 * Where someone stands with a group: `active`, a member; `pending`, asked to
 * join; `invited`, asked by the group; `banned`, kept out. Only active
 * members have a role other than `member`.
 */
export const MEMBER_STATUSES = [
  'active',
  'pending',
  'invited',
  'banned',
] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export const MAX_GROUP_TOPICS = 5;
export const MAX_GROUP_NAME_LENGTH = 80;

/** A role's place in GROUP_ROLES; -1 for no (active) membership. */
export function rankOf(role: GroupRole | null): number {
  return role === null ? -1 : GROUP_ROLES.indexOf(role);
}

/** Whether `role` (null: not an active member) is `min` or higher. */
export function atLeast(role: GroupRole | null, min: GroupRole): boolean {
  return rankOf(role) >= rankOf(min);
}

/** Whether an active member with `role` may post on a wall with `policy`. */
export function canPostInGroup(
  role: GroupRole | null,
  policy: GroupPostPolicy,
): boolean {
  return atLeast(role, policy === 'admins' ? 'admin' : 'member');
}

/**
 * Whether an active member with `role` may write as the group itself:
 * moderators and up always; other members when the group lets them
 * (`membersWriteAsGroup`).
 */
export function canWriteAsGroup(
  role: GroupRole | null,
  membersWriteAsGroup: boolean,
): boolean {
  return atLeast(role, membersWriteAsGroup ? 'member' : 'moderator');
}
