import { z } from 'zod';
import { reactionEmojiSchema } from '../common/emoji.js';
import { optionalPlainText, plainText } from '../common/plain-text.js';
import { MAX_COMMENT_LENGTH, MAX_POST_LENGTH } from '../posts/post-options.js';

/*
 * What the API between Pletyvo servers takes (GroupMembersApiController).
 * Posts and comments are named by their ActivityPub id, which the asking
 * server knows them by.
 */

/** `?uri=`: a post or comment of a group here, by its ActivityPub id. */
export const postUriQuerySchema = z.object({
  uri: z.url().max(2048).describe("The post's or comment's ActivityPub id."),
});
export type PostUriQuery = z.infer<typeof postUriQuerySchema>;

/** `POST /group-members-api/posts/state`. */
export const postStatesSchema = z.strictObject({
  uris: z
    .array(z.url().max(2048))
    .min(1)
    .max(50)
    .describe('The posts, by ActivityPub id: 50 at most.'),
});
export type PostStatesInput = z.infer<typeof postStatesSchema>;

const asSchema = z
  .url()
  .max(2048)
  .optional()
  .describe(
    "Whom to write as, by ActivityPub id: a persona of the person's in the group, or the group itself. Left out: the person.",
  );

/** `POST /group-members-api/groups/{slug}/posts`. */
export const remotePostInputSchema = z.strictObject({
  content: plainText(MAX_POST_LENGTH, { multiline: true }).describe(
    'Plain text; line breaks are kept and http(s) addresses become links.',
  ),
  visibility: z
    .enum(['public', 'members', 'wall_only'])
    .describe('Who may read it, as a post of the group says it.'),
  as: asSchema,
  pinned: z
    .boolean()
    .default(false)
    .describe("Pin it to the group's wall; only with `as` the group."),
});
export type RemotePostInput = z.infer<typeof remotePostInputSchema>;

/** `PATCH /group-members-api/posts`: the words of a post or comment. */
export const remoteEditInputSchema = z.strictObject({
  content: optionalPlainText(MAX_POST_LENGTH, { multiline: true }).describe(
    'Plain text; empty (or null) only for one with pictures.',
  ),
});
export type RemoteEditInput = z.infer<typeof remoteEditInputSchema>;

/** `PUT /group-members-api/comments/reaction`: one emoji. */
export const remoteReactionInputSchema = z.strictObject({
  emoji: reactionEmojiSchema,
});
export type RemoteReactionInput = z.infer<typeof remoteReactionInputSchema>;

/** `POST /group-members-api/posts/comments`. */
export const remoteCommentInputSchema = z.strictObject({
  uri: z.url().max(2048).describe('The post, by ActivityPub id.'),
  content: plainText(MAX_COMMENT_LENGTH, { multiline: true }).describe(
    'Plain text; line breaks are kept and http(s) addresses become links.',
  ),
  as: asSchema,
});
export type RemoteCommentInput = z.infer<typeof remoteCommentInputSchema>;
