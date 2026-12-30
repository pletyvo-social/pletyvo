import type { ActorSummary } from './actors'
import type { Friendship } from './friends'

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

/** What can be turned off: each notification type, and `message` (pushes of encrypted messages). */
export type MutableType = Exclude<NotificationType, 'post_failed'> | 'message'

export type NotificationSettings = { mutedTypes: MutableType[] }
