import type { NotificationType } from '../notifications/notification-types.js';

/**
 * What a group's server tells a member's server for that member to be
 * notified of (docs/guide/federation.md).
 */
export const NOTICE_TYPES = [
  'comment',
  'reply',
  'like',
  'reaction',
  'repost',
  'group_join_request',
] as const satisfies readonly NotificationType[];
export type NoticeType = (typeof NOTICE_TYPES)[number];

export function isNoticeType(type: NotificationType): type is NoticeType {
  return (NOTICE_TYPES as readonly NotificationType[]).includes(type);
}

/** On the group's server: what happened, or is over, for a member on another server. By ids only. */
export interface GroupNotice {
  type: NoticeType;
  groupId: string;
  /** The member told. */
  recipientActorId: string;
  /** Who did it. */
  actorId: string;
  /** The post or comment of the member's it is about; none for a request to join. */
  subjectId: string | null;
  /** The comment written, the share, or the membership asked for; none for a like or a reaction. */
  sourceId: string | null;
}

/**
 * On the member's server, once a notice came: NotificationListeners writes
 * the notification, or takes it back.
 */
export const NOTICE_EVENTS = {
  told: 'group_notice.told',
  over: 'group_notice.over',
} as const;

export interface NoticeTold {
  type: NoticeType;
  recipientActorId: string;
  actorId: string;
  postId: string | null;
  commentId: string | null;
  groupId: string | null;
  sourceKey: string;
  activityUri: string;
  /** Whose word it is, and when it was said: what it said over since then stays over. */
  groupUri: string;
  said: Date;
}

export interface NoticeOver {
  sourceKey: string;
}
