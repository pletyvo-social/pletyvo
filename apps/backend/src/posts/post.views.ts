import { stickerSchema } from '../stickers/sticker.views.js';
import { z } from 'zod';
import { imageSchema } from '../media/media.views.js';
import {
  actorSummarySchema,
  writtenBySchema,
} from '../profiles/profile.views.js';
import { POST_VISIBILITIES } from './post-options.js';

/** How many like a post or comment, and whether the viewer does. */
export const likesViewSchema = z
  .object({
    count: z.int().min(0),
    liked: z.boolean().describe('The viewer likes it; false when signed out.'),
  })
  .meta({ id: 'Likes' });
export type LikesView = z.infer<typeof likesViewSchema>;

/** The most kinds of emoji a comment shows: the most given. */
export const MAX_REACTION_KINDS = 20;

/** The emoji people reacted to a comment with, how many each, and the viewer's. */
export const reactionsViewSchema = z
  .object({
    items: z
      .array(
        z.object({
          emoji: z.string(),
          count: z.int().min(1),
          mine: z
            .boolean()
            .describe("The viewer's reaction; false when signed out."),
        }),
      )
      .max(MAX_REACTION_KINDS + 1)
      .describe(
        `The most given first, then the first given; at most ${MAX_REACTION_KINDS}, and the viewer's own after them when it is not among them.`,
      ),
    partial: z
      .boolean()
      .optional()
      .describe(
        "True in the answer to a reaction when the comment's server, which counts them, didn't say in time: `items` then lacks people of other servers. Show the counts known before, with the viewer's change.",
      ),
  })
  .meta({ id: 'Reactions' });
export type ReactionsView = z.infer<typeof reactionsViewSchema>;

/** Who reacted to a comment, and with what: a page. */
export const reactorPageSchema = z
  .object({
    items: z
      .array(z.object({ actor: actorSummarySchema, emoji: z.string() }))
      .describe(
        "The newest first; for a comment on another server's wall, people here before the rest.",
      ),
    nextCursor: z
      .uuid()
      .nullable()
      .describe(
        'Pass as `cursor` for the next, older page; null on the last one.',
      ),
  })
  .meta({ id: 'ReactorPage' });
export type ReactorPage = z.infer<typeof reactorPageSchema>;

/** The post a post shares, as it is now. */
export const sharedPostViewSchema = z
  .object({
    id: z.uuid(),
    url: z.string(),
    author: actorSummarySchema,
    wall: actorSummarySchema,
    content: z.string().describe('Safe HTML, as a post’s `content`.'),
    sticker: stickerSchema.nullable(),
    media: z.array(imageSchema),
    createdAt: z.date(),
    editedAt: z.date().nullable(),
  })
  .meta({ id: 'SharedPost' });
export type SharedPostView = z.infer<typeof sharedPostViewSchema>;

/** A post as one viewer sees it: "author → on wall", and what they may do with it. */
export const postViewSchema = z
  .object({
    id: z.uuid(),
    url: z.string().describe("The post's federated address."),
    author: actorSummarySchema.describe(
      'In whose name it is: a person, a persona, or the group whose wall it is on.',
    ),
    writtenBy: writtenBySchema
      .nullable()
      .describe(
        "Who wrote it as a persona or as the group, when the viewer may know: a persona's owner to the group's moderators (and its members, when the owner allows); the writer of what the group wrote to its moderators. Null otherwise.",
      ),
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
    sticker: stickerSchema.nullable(),
    media: z.array(imageSchema).describe('Its pictures and videos, in order.'),
    share: z
      .object({
        post: sharedPostViewSchema
          .nullable()
          .describe(
            'Null once that post is deleted, or when the viewer may not read it.',
          ),
      })
      .nullable()
      .describe('The post this one shares; null when it shares none.'),
    createdAt: z.date(),
    editedAt: z.date().nullable(),
    pinned: z
      .boolean()
      .describe("Pinned to the top of its group's wall, which it leads."),
    likes: likesViewSchema,
    comments: z
      .number()
      .int()
      .describe(
        'How many comments it has; `GET /posts/{id}/comments` lists them.',
      ),
    wordsOnly: z
      .boolean()
      .optional()
      .describe(
        "Set on a post of a group on another server that takes only words in comments, and no reactions, from people here: an older server, or one that isn't answering.",
      ),
    permissions: z.object({
      edit: z.boolean(),
      delete: z.boolean(),
      comment: z
        .boolean()
        .describe(
          "Whether the viewer may comment: anyone signed in on a person's wall, active members on a group's.",
        ),
      share: z
        .boolean()
        .describe(
          'Whether the viewer may share it on their own wall: a public post, not a comment.',
        ),
      pin: z
        .boolean()
        .describe(
          "Whether the viewer may pin or unpin it: a post written as the group, to the group's moderators and up.",
        ),
    }),
  })
  .meta({ id: 'Post' });
export type PostView = z.infer<typeof postViewSchema>;

/** A post whose photos and videos are still being processed, as its author sees it. */
export const pendingPostViewSchema = z
  .object({
    id: z.uuid().describe('Its own; the post gets another once published.'),
    wall: z
      .string()
      .describe(
        'The name of the wall it is for: a username, a group’s slug, or `@slug@server`.',
      ),
    author: actorSummarySchema.describe('In whose name it will be.'),
    text: z.string().nullable(),
    visibility: z.enum(POST_VISIBILITIES),
    photos: z.int().min(0).describe('How many it has.'),
    videos: z.int().min(0),
    createdAt: z.date(),
  })
  .meta({ id: 'PendingPost' });
export type PendingPostView = z.infer<typeof pendingPostViewSchema>;

export const pendingPostsViewSchema = z
  .object({ items: z.array(pendingPostViewSchema) })
  .meta({ id: 'PendingPosts' });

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
    replyTo: z
      .object({
        id: z
          .uuid()
          .nullable()
          .describe('Null when this server has no copy of it.'),
        author: actorSummarySchema,
      })
      .nullable()
      .describe(
        'The comment it answers, under the same post; null when it answers none, or that one is gone.',
      ),
    author: actorSummarySchema,
    writtenBy: writtenBySchema.nullable().describe("As a post's `writtenBy`."),
    content: z
      .string()
      .describe(
        'Safe HTML made from `text`: escaped, in <p> and <br>, http(s) links only.',
      ),
    text: z.string().nullable().describe('The text as written, for editing.'),
    sticker: stickerSchema.nullable(),
    media: z.array(imageSchema).describe('Its pictures, in order.'),
    createdAt: z.date(),
    editedAt: z.date().nullable(),
    likes: likesViewSchema,
    reactions: reactionsViewSchema,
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
