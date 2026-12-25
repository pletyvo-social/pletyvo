import { i18nIssueMessage } from '@nestjs/i18n';
import { reactionEmojiSchema } from '../common/emoji.js';
import { z } from 'zod';
import { optionalPlainText } from '../common/plain-text.js';
import { strictObject } from '../common/strict-object.js';
import { MAX_ALT_TEXT_LENGTH } from '../media/media-options.js';
import { isVideoPath, uploadPathSchema } from '../media/uploads.schemas.js';
import {
  MAX_COMMENT_LENGTH,
  MAX_POST_LENGTH,
  MAX_POST_MEDIA,
  MAX_POST_VIDEOS,
  POST_VISIBILITIES,
} from './post-options.js';

const contentSchema = optionalPlainText(MAX_POST_LENGTH, { multiline: true })
  .default(null)
  .describe(
    'Plain text; line breaks are kept and http(s) addresses become links. May be left out (or empty) when `mediaIds` names a picture.',
  );

/**
 * A post or a comment says something: words, pictures or a sticker.
 * Refused on `content`, where the words would go.
 */
export const TEXT_OR_PHOTO = {
  path: ['content'],
  error: i18nIssueMessage('validation.textOrPhoto'),
};
export const STICKER_ALONE = {
  path: ['stickerId'],
  error: i18nIssueMessage('validation.stickerAlone'),
};
const hasContent = (input: {
  content: string | null;
  stickerId?: string;
  mediaIds: string[];
}) => !!input.stickerId || input.content !== null || input.mediaIds.length > 0;

const asSchema = z
  .uuid()
  .optional()
  .describe(
    "Whom to write as, on a group's wall: one of the user's personas in that group (its actor id), or the group itself (its actor id; moderators and up). Left out: the user.",
  );

const mediaIdsSchema = z
  .array(z.uuid())
  .max(MAX_POST_MEDIA)
  .refine((ids) => new Set(ids).size === ids.length, 'expected no repeats')
  .default([])
  .describe(
    '`post_image` pictures the author uploaded (`POST /api/v1/media`), in the order shown.',
  );

const draftIdSchema = z
  .uuid()
  .toLowerCase()
  .optional()
  .describe(
    "The app's id of the draft, the same when it is sent again: in a group on another server it is then posted once, though the first answer was lost. Has no effect elsewhere.",
  );

/** What a post is made of, but for its pictures, videos or sticker. */
const postFields = {
  content: contentSchema,
  visibility: z
    .enum(POST_VISIBILITIES)
    .default('public')
    .describe(
      "public: whoever may see the wall, and later other servers. wall_only: the same readers, but it stays on the wall (not in feeds of friends or members, not sent to other servers). followers: on a group's wall, its members; on a person's, the author and the wall owner, and the owner's friends too when the owner writes it on their own wall (sent to their friends on other servers too).",
    ),
  as: asSchema,
  draftId: draftIdSchema,
  pinned: z
    .boolean()
    .default(false)
    .describe(
      "Pin it to the top of the group's wall, in place of the post pinned before; only with `as` the group.",
    ),
};

export const createPostSchema = strictObject({
  ...postFields,
  stickerId: z
    .uuid()
    .optional()
    .describe(
      'One live sticker, without photos. A sticker comment also omits text.',
    ),
  mediaIds: mediaIdsSchema,
})
  .refine(hasContent, TEXT_OR_PHOTO)
  .refine((x) => !x.stickerId || !x.mediaIds.length, STICKER_ALONE);
export type CreatePostInput = z.infer<typeof createPostSchema>;

/** `POST /walls/{wall}/pending-posts`: a post with files the browser uploaded to the storage. */
export const pendingPostSchema = strictObject({
  ...postFields,
  uploads: z
    .array(
      strictObject({
        path: uploadPathSchema.describe(
          'The `path` `POST /uploads` gave, once the upload has finished.',
        ),
        altText: optionalPlainText(MAX_ALT_TEXT_LENGTH, { multiline: true })
          .default(null)
          .describe(
            'Describes the photo or the video for people who can’t see it.',
          ),
      }),
    )
    .min(1)
    .max(MAX_POST_MEDIA)
    .refine(
      (files) => new Set(files.map((f) => f.path)).size === files.length,
      'expected no repeats',
    )
    .refine(
      (files) =>
        files.filter((f) => isVideoPath(f.path)).length <= MAX_POST_VIDEOS,
      `expected at most ${MAX_POST_VIDEOS} videos`,
    )
    .describe(
      `Photos and videos, in the order shown: up to ${MAX_POST_MEDIA}, of them up to ${MAX_POST_VIDEOS} videos.`,
    ),
});
export type PendingPostInput = z.infer<typeof pendingPostSchema>;
/** What of it is kept until it is published, beside its files. */
export type PendingInput = Omit<PendingPostInput, 'uploads' | 'draftId'>;

/**
 * Only the text changes: who could read a post may already have it (and
 * other servers too), so narrowing its audience afterwards would mislead.
 * Empty is for a share, whose words may be cleared as they may be left out
 * when sharing, and for a post or a comment with pictures; the service
 * refuses it for one without, knowing which one it is.
 */
export const updatePostSchema = strictObject({
  content: optionalPlainText(MAX_POST_LENGTH, { multiline: true }).describe(
    'Plain text; line breaks are kept and http(s) addresses become links. Empty (or null) for a share, or a post or a comment with pictures: one without needs some.',
  ),
});
export type UpdatePostInput = z.infer<typeof updatePostSchema>;

export const createCommentSchema = strictObject({
  content: optionalPlainText(MAX_COMMENT_LENGTH, { multiline: true })
    .default(null)
    .describe(
      'Plain text; line breaks are kept and http(s) addresses become links. May be left out (or empty) when `mediaIds` names a picture.',
    ),
  stickerId: z
    .uuid()
    .optional()
    .describe(
      'One live sticker, without photos. A sticker comment also omits text.',
    ),
  mediaIds: mediaIdsSchema,
  replyTo: z
    .uuid()
    .optional()
    .describe(
      'The comment this one answers, under the same post; its author is told.',
    ),
  as: asSchema,
  draftId: draftIdSchema,
})
  .refine(hasContent, TEXT_OR_PHOTO)
  .refine(
    (x) => !x.stickerId || (!x.content && !x.mediaIds.length),
    STICKER_ALONE,
  );
export type CreateCommentInput = z.infer<typeof createCommentSchema>;

/**
 * Sharing a post on the user's own wall, with their words above it or
 * none. The share is a post of its own, with its own visibility.
 */
export const sharePostSchema = strictObject({
  content: optionalPlainText(MAX_POST_LENGTH, { multiline: true })
    .default(null)
    .describe('The sharer’s own words above the shared post; may be left out.'),
  visibility: createPostSchema.shape.visibility,
});
export type SharePostInput = z.infer<typeof sharePostSchema>;

/** `?cursor=<id of the last post seen>&limit=20`, newest first. Unknown parameters are ignored. */
export const pageQuerySchema = z.object({
  cursor: z
    .uuid()
    .optional()
    .describe('`nextCursor` from the previous page; leave out for the newest.'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe('Posts per page.'),
});
export type PageQuery = z.infer<typeof pageQuerySchema>;

export const postIdParamSchema = z.uuid().describe('The post id.');

/** `PUT /posts/{id}/reaction`: one emoji. */
export const reactSchema = z.strictObject({
  emoji: reactionEmojiSchema.describe(
    'One emoji (RGI): skin tones, flags and joined sequences too; no custom `:shortcode:`.',
  ),
});
export type ReactInput = z.infer<typeof reactSchema>;

/** A person's handle or name as typed into a URL; `me` for the viewer. */
export const wallParamSchema = z
  .string()
  .min(1)
  .max(320)
  .describe(
    'Whose wall: a username or group slug (`olena`, `kyiv_cats`), a handle (`@olena@example.org`), or `me`.',
  );
