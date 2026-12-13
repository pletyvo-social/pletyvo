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
    mutualFriends: z
      .number()
      .int()
      .describe('How many friends the user and this person have in common.'),
    message: z
      .string()
      .nullable()
      .describe(
        'The words sent with the request, while it waits for an answer; null otherwise.',
      ),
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

/** Someone looked up by address, before asking them. */
export const friendLookupSchema = friendViewSchema
  .extend({
    since: z
      .date()
      .nullable()
      .describe(
        'When they became friends, or when the request was made; null with nothing between them.',
      ),
    summary: z
      .string()
      .nullable()
      .describe('"About me", plain text with line breaks.'),
  })
  .meta({ id: 'FriendLookup' });
export type FriendLookup = z.infer<typeof friendLookupSchema>;

/** How many friends and requests the user has, and on which servers. */
export const friendSummarySchema = z
  .object({
    friends: z.number().int(),
    incoming: z.number().int().describe('Requests waiting for the user.'),
    outgoing: z.number().int().describe('Requests the user waits on.'),
    servers: z
      .array(
        z.object({
          domain: z.string(),
          local: z.boolean().describe('This server.'),
          friends: z.number().int(),
        }),
      )
      .describe('The servers of the user’s friends, the most friends first.'),
  })
  .meta({ id: 'FriendSummary' });
export type FriendSummary = z.infer<typeof friendSummarySchema>;
