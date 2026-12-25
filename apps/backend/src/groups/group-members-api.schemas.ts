import { z } from 'zod';
import { reactionEmojiSchema } from '../common/emoji.js';
import { optionalPlainText } from '../common/plain-text.js';
import { updateObject } from '../common/strict-object.js';
import {
  MAX_COMMENT_LENGTH,
  MAX_POST_LENGTH,
  MAX_POST_MEDIA,
  MAX_POST_VIDEOS,
} from '../posts/post-options.js';
import { personaFields } from '../personas/persona.schemas.js';
import { STICKER_ALONE, TEXT_OR_PHOTO } from '../posts/post.schemas.js';
import { groupSettingsFields } from './group.schemas.js';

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

/** A picture on the asking server, which is copied here before anything is stored. */
const pictureSchema = z.strictObject({
  url: z.url({ protocol: /^https?$/ }).max(2048),
  alt: optionalPlainText(1500, { multiline: true }).default(null),
});
export type SentPicture = z.infer<typeof pictureSchema>;

const mediaSchema = z
  .array(pictureSchema)
  .max(MAX_POST_MEDIA)
  .default([])
  .describe(
    'Pictures, in order: all of them are copied, or nothing is posted.',
  );

/** A picture or a video (then `url` is its poster's), as `groupMembers` 3 takes them. */
const postMediumSchema = pictureSchema.extend({
  video: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .optional()
    .describe('The MP4 (H.264, AAC) at the asking server, for a video.'),
});
export type SentMedium = z.infer<typeof postMediumSchema>;

const postMediaSchema = z
  .array(postMediumSchema)
  .max(MAX_POST_MEDIA)
  .refine(
    (media) => media.filter((m) => m.video).length <= MAX_POST_VIDEOS,
    `expected at most ${MAX_POST_VIDEOS} videos`,
  )
  .default([])
  .describe(
    'Pictures and videos, in order: all of them are copied, or nothing is posted. With videos the answer can take minutes; asked again with the same `draft`, it is posted once.',
  );

const stickerSchema = z
  .union([z.strictObject({ id: z.uuid() }), pictureSchema])
  .optional()
  .describe(
    "One sticker, without pictures: of a group's pack here (`id`), or the picture of one from a pack on the asking server.",
  );

const hasContent = (input: {
  content: string | null;
  media: SentPicture[];
  sticker?: unknown;
}) => !!input.sticker || input.content !== null || input.media.length > 0;

const draftSchema = z
  .uuid()
  .toLowerCase()
  .optional()
  .describe(
    "The asking server's id of what the person writes: sent again, it is posted once, and answered as it was.",
  );

/** `POST /group-members-api/groups/{slug}/posts`. */
export const remotePostInputSchema = z
  .strictObject({
    content: optionalPlainText(MAX_POST_LENGTH, { multiline: true })
      .default(null)
      .describe(
        'Plain text; line breaks are kept and http(s) addresses become links.',
      ),
    media: postMediaSchema,
    sticker: stickerSchema,
    draft: draftSchema,
    visibility: z
      .enum(['public', 'members', 'wall_only'])
      .describe('Who may read it, as a post of the group says it.'),
    as: asSchema,
    pinned: z
      .boolean()
      .default(false)
      .describe("Pin it to the group's wall; only with `as` the group."),
  })
  .refine(hasContent, TEXT_OR_PHOTO)
  .refine((x) => !x.sticker || !x.media.length, STICKER_ALONE);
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
export const remoteCommentInputSchema = z
  .strictObject({
    uri: z.url().max(2048).describe('The post, by ActivityPub id.'),
    content: optionalPlainText(MAX_COMMENT_LENGTH, { multiline: true })
      .default(null)
      .describe(
        'Plain text; line breaks are kept and http(s) addresses become links.',
      ),
    replyTo: z
      .url()
      .max(2048)
      .optional()
      .describe(
        'The comment it answers, under the same post, by ActivityPub id.',
      ),
    media: mediaSchema,
    sticker: stickerSchema,
    draft: draftSchema,
    as: asSchema,
  })
  .refine(hasContent, TEXT_OR_PHOTO)
  .refine((x) => !x.sticker || (!x.content && !x.media.length), STICKER_ALONE);
export type RemoteCommentInput = z.infer<typeof remoteCommentInputSchema>;

const personaAvatarSchema = pictureSchema
  .nullable()
  .describe('Its picture, on the asking server; null for none.');

/** `POST /group-members-api/groups/{slug}/personas`. */
export const remotePersonaInputSchema = z.strictObject({
  name: personaFields.name,
  bio: personaFields.bio.default(null),
  avatar: personaAvatarSchema.default(null),
  accent: personaFields.accent.default('sand'),
  ownerVisibleTo: personaFields.ownerVisibleTo.default('moderators'),
});
export type RemotePersonaInput = z.infer<typeof remotePersonaInputSchema>;

/** `PATCH /group-members-api/personas/{name}`: only the fields sent change. */
export const remotePersonaEditSchema = z.strictObject({
  name: personaFields.name.optional(),
  bio: personaFields.bio.optional(),
  avatar: personaAvatarSchema.optional(),
  accent: personaFields.accent.optional(),
  ownerVisibleTo: personaFields.ownerVisibleTo.optional(),
});
export type RemotePersonaEdit = z.infer<typeof remotePersonaEditSchema>;

const groupPictureSchema = pictureSchema
  .nullable()
  .optional()
  .describe('On the asking server, copied here; null takes it away.');

/** `PATCH /group-members-api/groups/{slug}`: only the fields sent change. */
export const remoteGroupEditSchema = updateObject({
  ...groupSettingsFields,
  avatar: groupPictureSchema,
  cover: groupPictureSchema,
});
export type RemoteGroupEdit = z.infer<typeof remoteGroupEditSchema>;
