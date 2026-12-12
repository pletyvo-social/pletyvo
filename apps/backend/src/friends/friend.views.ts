import { z } from 'zod';
import { FRIENDSHIPS } from '../follows/follows.service.js';
import { actorSummarySchema } from '../profiles/profile.views.js';

export const friendshipSchema = z
  .enum(FRIENDSHIPS)
  .describe(
    'none: nothing between them. friends: friends. requested: the user asked and waits for an answer. incoming: they asked the user.',
  );

/** Someone in the user's friends or requests. */
export const friendViewSchema = z
  .object({
    actor: actorSummarySchema,
    friendship: friendshipSchema,
    since: z
      .date()
      .describe('When they became friends, or when the request was made.'),
  })
  .meta({ id: 'Friend' });
export type FriendView = z.infer<typeof friendViewSchema>;

export const friendPageSchema = z
  .object({
    items: z.array(friendViewSchema).describe('The latest first.'),
    nextCursor: z
      .uuid()
      .nullable()
      .describe('Pass as `cursor` for the next page; null on the last one.'),
  })
  .meta({ id: 'FriendPage' });
export type FriendPage = z.infer<typeof friendPageSchema>;
