import { z } from 'zod';
import { actorSummarySchema } from '../profiles/profile.views.js';
import { USER_ROLES } from '../users/user-role.js';

/** A person of this server as the Moderation page shows them. Never their email. */
export const moderatedUserSchema = z
  .object({
    actor: actorSummarySchema,
    role: z.enum(USER_ROLES),
    verified: z.boolean(),
    blockedUntil: z
      .date()
      .nullable()
      .describe('When their block ends; null unless one is in force.'),
    blockReason: z
      .string()
      .nullable()
      .describe("The block's reason, as they read it; null with no block."),
    banned: z.boolean(),
    createdAt: z.date().describe('When they signed up.'),
  })
  .meta({ id: 'ModeratedUser' });
export type ModeratedUser = z.infer<typeof moderatedUserSchema>;

export const moderatedUserPageSchema = z
  .object({
    items: z.array(moderatedUserSchema),
    nextCursor: z
      .uuid()
      .nullable()
      .describe('Pass as `cursor` for the next page; null on the last.'),
  })
  .meta({ id: 'ModeratedUserPage' });
export type ModeratedUserPage = z.infer<typeof moderatedUserPageSchema>;
