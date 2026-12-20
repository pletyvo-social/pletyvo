import { z } from 'zod';
import { plainText } from '../common/plain-text.js';
import { MAX_COMMENT_LENGTH } from '../posts/post-options.js';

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

/** `POST /group-members-api/posts/comments`. */
export const remoteCommentInputSchema = z.strictObject({
  uri: z.url().max(2048).describe('The post, by ActivityPub id.'),
  content: plainText(MAX_COMMENT_LENGTH, { multiline: true }).describe(
    'Plain text; line breaks are kept and http(s) addresses become links.',
  ),
});
export type RemoteCommentInput = z.infer<typeof remoteCommentInputSchema>;
