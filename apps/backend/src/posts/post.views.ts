import { z } from 'zod';
import { imageSchema } from '../media/media.views.js';
import { actorSummarySchema } from '../profiles/profile.views.js';
import { POST_VISIBILITIES } from './post-options.js';

/** A post as one viewer sees it: "author → on wall", and what they may do with it. */
export const postViewSchema = z
  .object({
    id: z.uuid(),
    url: z.string().describe("The post's federated address."),
    author: actorSummarySchema,
    wall: actorSummarySchema.describe(
      'Whose wall it is on; the author, on their own.',
    ),
    content: z
      .string()
      .describe(
        'Safe HTML made from `text`: escaped, in <p> and <br>, http(s) links only.',
      ),
    text: z.string().nullable().describe('The text as written, for editing.'),
    visibility: z
      .enum(POST_VISIBILITIES)
      .describe('Who may read it; see the `visibility` of a new post.'),
    media: z.array(imageSchema).describe('Its pictures, in order.'),
    createdAt: z.date(),
    editedAt: z.date().nullable(),
    comments: z
      .number()
      .int()
      .describe(
        'How many comments it has; `GET /posts/{id}/comments` lists them.',
      ),
    permissions: z.object({
      edit: z.boolean(),
      delete: z.boolean(),
      comment: z
        .boolean()
        .describe(
          "Whether the viewer may comment: anyone signed in on a person's wall, active members on a group's.",
        ),
    }),
  })
  .meta({ id: 'Post' });
export type PostView = z.infer<typeof postViewSchema>;

export const postPageSchema = z
  .object({
    items: z.array(postViewSchema).describe('Newest first.'),
    nextCursor: z
      .uuid()
      .nullable()
      .describe(
        'Pass as `cursor` for the next, older page; null on the last one.',
      ),
  })
  .meta({ id: 'PostPage' });
export type PostPage = z.infer<typeof postPageSchema>;

/** A comment under a post, as one viewer sees it. */
export const commentViewSchema = z
  .object({
    id: z.uuid(),
    postId: z.uuid().describe('The post it is under.'),
    author: actorSummarySchema,
    content: z
      .string()
      .describe(
        'Safe HTML made from `text`: escaped, in <p> and <br>, http(s) links only.',
      ),
    text: z.string().nullable().describe('The text as written, for editing.'),
    createdAt: z.date(),
    editedAt: z.date().nullable(),
    permissions: z.object({ edit: z.boolean(), delete: z.boolean() }),
  })
  .meta({ id: 'Comment' });
export type CommentView = z.infer<typeof commentViewSchema>;

export const commentPageSchema = z
  .object({
    items: z
      .array(commentViewSchema)
      .describe('Newest first; show them the other way round.'),
    nextCursor: z
      .uuid()
      .nullable()
      .describe(
        'Pass as `cursor` for the next, older page; null on the last one.',
      ),
  })
  .meta({ id: 'CommentPage' });
export type CommentPage = z.infer<typeof commentPageSchema>;
