import { z } from 'zod';
import { friendshipSchema } from '../friends/friend.views.js';
import { actorSummarySchema } from '../profiles/profile.views.js';
import { MUTE_TYPES, NOTIFICATION_TYPES } from './notification-types.js';

/**
 * One line of the list: a notification, or several of one type about one
 * post shown together ("Olena and 3 others liked your post").
 */
export const notificationSchema = z
  .object({
    id: z
      .uuid()
      .describe(
        "The group's latest notification. Reading or dismissing it reads or dismisses the group, up to it.",
      ),
    type: z.enum(NOTIFICATION_TYPES),
    actors: z
      .array(actorSummarySchema)
      .describe('Who did it: up to three, the latest first.'),
    actorCount: z
      .number()
      .int()
      .describe('How many people did it, the ones not in `actors` too.'),
    post: z
      .object({
        id: z.uuid(),
        excerpt: z.string().describe('The start of its text.'),
        wall: actorSummarySchema.describe('The wall it is on.'),
      })
      .nullable()
      .describe(
        'The post it is about, if any. For a comment, the post it is on.',
      ),
    comment: z
      .object({
        id: z.uuid(),
        excerpt: z.string().describe('The start of its text.'),
      })
      .nullable()
      .describe(
        'The comment it is about, if any: the one written on `post` (`comment`), or the one liked, so the line is about it and not about `post` (`like`).',
      ),
    group: actorSummarySchema
      .nullable()
      .describe('The group, for the group types.'),
    friendship: friendshipSchema
      .nullable()
      .describe(
        'For friend requests and accepted ones, where the user and the person stand now (a request answered meanwhile shows it).',
      ),
    emoji: z
      .string()
      .nullable()
      .describe(
        'For a `reaction`, the emoji of who reacted last, as it is now; null otherwise, or once taken back.',
      ),
    failedPost: z
      .object({
        text: z.string().nullable().describe('What it said, whole.'),
        reason: z
          .string()
          .describe(
            'The error code of why: `INVALID_VIDEO`, `VIDEO_TOO_LONG`, `INVALID_IMAGE`, `WALL_CLOSED`, ...; `PROCESSING_FAILED` for anything else.',
          ),
      })
      .nullable()
      .describe(
        'For `post_failed`: the user’s post that couldn’t be published, and is gone.',
      ),
    read: z.boolean(),
    createdAt: z.date().describe('When the latest of the group happened.'),
  })
  .meta({ id: 'Notification' });
export type NotificationView = z.infer<typeof notificationSchema>;

export const notificationPageSchema = z
  .object({
    items: z
      .array(notificationSchema)
      .describe('The latest first, by their latest notification.'),
    nextCursor: z
      .uuid()
      .nullable()
      .describe('Pass as `cursor` for the next page; null on the last one.'),
  })
  .meta({ id: 'NotificationPage' });
export type NotificationPage = z.infer<typeof notificationPageSchema>;

/** The most `unread-count` counts: a badge shows "99+" past 99. */
export const UNREAD_COUNT_LIMIT = 100;

export const unreadCountSchema = z
  .object({
    count: z
      .number()
      .int()
      .max(UNREAD_COUNT_LIMIT)
      .describe(
        `Unread lines of the list (a group counts once), at most ${UNREAD_COUNT_LIMIT}.`,
      ),
  })
  .meta({ id: 'UnreadNotificationCount' });
export type UnreadCount = z.infer<typeof unreadCountSchema>;

export const notificationSettingsSchema = z
  .object({
    mutedTypes: z
      .array(z.enum(MUTE_TYPES))
      .describe(
        'Types the user gets no notifications of; `message`: no pushes of new messages.',
      ),
  })
  .meta({ id: 'NotificationSettings' });
export type NotificationSettingsView = z.infer<
  typeof notificationSettingsSchema
>;
