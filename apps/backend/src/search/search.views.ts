import { z } from 'zod';
import { friendshipSchema } from '../friends/friend.views.js';
import { actorSummarySchema } from '../profiles/profile.views.js';

/** A person found by name, or by address. */
export const personResultSchema = z
  .object({
    actor: actorSummarySchema,
    friendship: friendshipSchema,
    local: z.boolean().describe('Whether they are on this server.'),
    self: z.boolean().describe('Whether it is the signed-in user.'),
  })
  .meta({ id: 'PersonResult' });
export type PersonResult = z.infer<typeof personResultSchema>;

export const personPageSchema = z
  .object({
    items: z.array(personResultSchema).describe('The newest accounts first.'),
    nextCursor: z
      .uuid()
      .nullable()
      .describe('Pass as `cursor` for the next page; null on the last one.'),
  })
  .meta({ id: 'PersonPage' });
export type PersonPage = z.infer<typeof personPageSchema>;
