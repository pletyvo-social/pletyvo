import { z } from 'zod';
import { plainText } from '../common/plain-text.js';
import { strictObject } from '../common/strict-object.js';

/** Who `GET /admin/users` lists. */
export const MODERATION_FILTERS = [
  'all',
  'blocked',
  'banned',
  'verified',
  'admins',
] as const;
export type ModerationFilter = (typeof MODERATION_FILTERS)[number];

/** A block lasts at most this long; longer is a ban. */
export const BLOCK_MAX_DAYS = 365;

/** What the person reads at sign-in: at most this many characters. */
export const BLOCK_REASON_MAX = 500;

/** `GET /admin/users`. */
export const moderatedUsersQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((value) => value || undefined)
    .describe('Only people whose username or name contains this (case ignored).'),
  filter: z
    .enum(MODERATION_FILTERS)
    .default('all')
    .describe(
      'all; blocked (a block in force); banned; verified; admins (the administrators).',
    ),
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
    .describe('People per page.'),
});
export type ModeratedUsersQuery = z.infer<typeof moderatedUsersQuerySchema>;

/** The person acted on, in a URL; any other string simply isn't found. */
export const moderatedUsernameParamSchema = z
  .string()
  .max(64)
  .describe(
    'The username of a person of this server. Not `me`: administrators are not acted on.',
  );

/** `PUT /admin/users/:username/block`. */
export const blockInputSchema = strictObject({
  until: z.iso
    .datetime({ offset: true })
    .describe(
      `When the block ends: in the future, at most ${BLOCK_MAX_DAYS} days ahead.`,
    ),
  reason: plainText(BLOCK_REASON_MAX, { multiline: true }).describe(
    'Why, in the words the person reads when they try to sign in. Trimmed; empty, or only spaces, is refused.',
  ),
});
export type BlockInput = z.infer<typeof blockInputSchema>;
