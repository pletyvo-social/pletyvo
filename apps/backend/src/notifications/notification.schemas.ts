import { z } from 'zod';
import { strictObject } from '../common/strict-object.js';
import { MUTE_TYPES, NOTIFICATION_TYPES } from './notification-types.js';

export const notificationTypeSchema = z.enum(NOTIFICATION_TYPES);

/** `GET /notifications`. */
export const notificationsQuerySchema = z.object({
  cursor: z
    .uuid()
    .optional()
    .describe('`nextCursor` from the previous page; leave out for the first.'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe('Groups per page.'),
  types: z
    .string()
    .transform((list) => list.split(','))
    .pipe(z.array(notificationTypeSchema).min(1))
    .optional()
    .describe(
      'Only these types, comma-separated (`friend_request,friend_accepted`). Leave out for all.',
    ),
});
export type NotificationsQuery = z.infer<typeof notificationsQuerySchema>;

export const notificationIdParamSchema = z
  .uuid()
  .describe('A notification id: the `id` of a group in the list.');

/** `POST /notifications/read-all`. */
export const readAllSchema = strictObject({
  upTo: z
    .uuid()
    .describe(
      'The newest notification the user saw: it and everything before it is read, what came after stays unread.',
    ),
});
export type ReadAllInput = z.infer<typeof readAllSchema>;

/** `PATCH /notifications/settings`. */
export const updateNotificationSettingsSchema = strictObject({
  mutedTypes: z
    .array(z.enum(MUTE_TYPES))
    .refine(
      (types) => new Set(types).size === types.length,
      'expected no repeats',
    )
    .describe(
      'Types the user gets no notifications of, and `message` for no pushes of new messages; [] for all of them.',
    ),
});
export type UpdateNotificationSettingsInput = z.infer<
  typeof updateNotificationSettingsSchema
>;
