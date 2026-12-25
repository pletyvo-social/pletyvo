/**
 * What a notification tells, one name each. The list feeds the database's
 * CHECK constraints, request validation and the OpenAPI document; a new type
 * needs a migration that widens both constraints.
 *
 * - `friend_request`: someone asks to be friends. `friend_accepted`: they said yes.
 * - `comment`, `reply`: a comment on the person's post, a reply to their comment.
 * - `like`, `repost`: their post or comment was liked, their post shared.
 * - `reaction`: someone reacted to their comment with an emoji.
 * - `mention`: they were mentioned with @. `wall_post`: someone wrote on their wall.
 * - `group_invite`: an invitation to a group. `group_join_request`: someone
 *   asks to join a group they moderate. `group_join_approved`: their request
 *   to join was approved.
 * - `post_failed`: their own post couldn't be published, as a photo or a video
 *   of it couldn't be processed. From themselves; can't be turned off, as
 *   nothing else tells them the post is gone.
 */
export const NOTIFICATION_TYPES = [
  'friend_request',
  'friend_accepted',
  'comment',
  'reply',
  'like',
  'repost',
  'mention',
  'wall_post',
  'group_invite',
  'group_join_request',
  'group_join_approved',
  'reaction',
  'post_failed',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Types whose notifications about one post or comment show as one: "Olena and 3 others liked…". */
const GROUPED_TYPES: ReadonlySet<NotificationType> = new Set([
  'like',
  'repost',
  'reaction',
]);

/**
 * The key a notification is grouped under: `like:{postId}` for a grouped
 * type, `single:{id}` (a group of its own) otherwise.
 */
export function groupKeyOf(
  type: NotificationType,
  target: string | null,
  id: string,
): string {
  return GROUPED_TYPES.has(type) && target
    ? `${type}:${target}`
    : `single:${id}`;
}

/** `'friend_request', 'friend_accepted', ...`: the list as SQL literals. */
export const NOTIFICATION_TYPES_SQL = NOTIFICATION_TYPES.map(
  (type) => `'${type}'`,
).join(', ');

/**
 * What a person can turn off: each type of notification, and `message`, the
 * pushes of new encrypted messages and chat requests. Those are no
 * notifications (they have no line in the list, and the open tabs still
 * hear of them); only the push stops.
 */
export type MuteType = Exclude<NotificationType, 'post_failed'> | 'message';
export const MUTE_TYPES: readonly MuteType[] = [
  ...NOTIFICATION_TYPES.filter((type) => type !== 'post_failed'),
  'message',
];

/** The same as SQL literals, for the settings' CHECK constraint. */
export const MUTE_TYPES_SQL = MUTE_TYPES.map((type) => `'${type}'`).join(', ');

/** Roles that see and approve requests to join (GroupPolicy.moderate). */
export const MODERATOR_ROLES = ['moderator', 'admin', 'owner'] as const;
