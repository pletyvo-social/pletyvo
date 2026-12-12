import { z } from 'zod';
import { optionalPlainText } from '../common/plain-text.js';
import { strictObject } from '../common/strict-object.js';

const cursorSchema = z
  .uuid()
  .optional()
  .describe('`nextCursor` from the previous page; leave out for the first.');
const limitSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(50)
  .default(20)
  .describe('Items per page.');

/** `GET /friends`. */
export const friendsQuerySchema = z.object({
  query: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((value) => value || undefined)
    .describe(
      'Only friends whose name or username contains this (case ignored).',
    ),
  server: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .optional()
    .transform((value) => value || undefined)
    .describe(
      'Only friends from this server, by domain (`pletyvo.social`); this server’s own domain for its people.',
    ),
  cursor: cursorSchema,
  limit: limitSchema,
});
export type FriendsQuery = z.infer<typeof friendsQuerySchema>;

const directionSchema = z.enum(['incoming', 'outgoing']);
export type RequestDirection = z.infer<typeof directionSchema>;

/** `GET /friends/requests?direction=`. */
export const friendRequestsQuerySchema = z.object({
  direction: directionSchema
    .default('incoming')
    .describe(
      'incoming: people who asked the user. outgoing: people the user asked.',
    ),
  cursor: cursorSchema,
  limit: limitSchema,
});
export type FriendRequestsQuery = z.infer<typeof friendRequestsQuerySchema>;

/** `POST /friends/requests`. */
export const friendRequestSchema = strictObject({
  address: z
    .string()
    .trim()
    .min(1)
    .max(320)
    .describe(
      'Whom to ask: a username (`olena`) or address (`@olena@example.org`).',
    ),
  // Blank (after normalizing) or `null` is no message: never stored as ''.
  message: optionalPlainText(300, { multiline: true })
    .optional()
    .transform((value) => value ?? undefined)
    .describe('A few words for the person asked; shown with the request.'),
});
export type FriendRequestInput = z.infer<typeof friendRequestSchema>;

/** `GET /friends/lookup?address=`. */
export const friendLookupQuerySchema = z.object({
  address: z
    .string()
    .trim()
    .min(1)
    .max(320)
    .describe(
      'Whom to look up: a username (`olena`) or address (`@olena@example.org`).',
    ),
});
export type FriendLookupQuery = z.infer<typeof friendLookupQuerySchema>;

export const friendParamSchema = z
  .string()
  .min(1)
  .max(320)
  .describe(
    'The person: a username (`olena`) or handle (`@olena@example.org`).',
  );

/** `DELETE /friends/requests/{person}?direction=`. */
export const dropRequestQuerySchema = z.object({
  direction: directionSchema
    .optional()
    .describe(
      'incoming: turn down their request. outgoing: take back the user’s. Leave out for whichever there is.',
    ),
});
export type DropRequestQuery = z.infer<typeof dropRequestQuerySchema>;
