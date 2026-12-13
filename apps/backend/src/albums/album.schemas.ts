import { z } from 'zod';
import { optionalPlainText, plainText } from '../common/plain-text.js';
import { strictObject, updateObject } from '../common/strict-object.js';
import {
  MAX_ALBUM_DESCRIPTION_LENGTH,
  MAX_ALBUM_TITLE_LENGTH,
  MAX_PHOTO_CAPTION_LENGTH,
  MAX_PHOTOS_PER_ADD,
} from './album-options.js';

export const albumIdParamSchema = z.uuid().describe('The album id.');
export const photoIdParamSchema = z
  .uuid()
  .describe('The photo: the id of its picture (`Image.id`).');

const title = plainText(MAX_ALBUM_TITLE_LENGTH).describe('The album’s name.');
const description = optionalPlainText(MAX_ALBUM_DESCRIPTION_LENGTH, {
  multiline: true,
}).describe('A few words about the album; empty or `null` clears it.');

/** `POST /albums`. */
export const createAlbumSchema = strictObject({
  title,
  description: description.optional(),
});
export type CreateAlbumInput = z.infer<typeof createAlbumSchema>;

/** `PATCH /albums/{id}`. */
export const updateAlbumSchema = updateObject({
  title: title.optional(),
  description: description.optional(),
  coverMediaId: z
    .uuid()
    .nullable()
    .optional()
    .describe(
      'A photo of this album to show for it; `null`: its newest photo.',
    ),
});
export type UpdateAlbumInput = z.infer<typeof updateAlbumSchema>;

/** `POST /albums/{id}/photos`. */
export const addPhotosSchema = strictObject({
  mediaIds: z
    .array(z.uuid())
    .min(1)
    .max(MAX_PHOTOS_PER_ADD)
    .describe(
      'Pictures the user uploaded as `post_image` and hasn’t put anywhere yet, in order.',
    ),
});
export type AddPhotosInput = z.infer<typeof addPhotosSchema>;

/** `PATCH /albums/{id}/photos/{photoId}`. */
export const updatePhotoSchema = strictObject({
  caption: optionalPlainText(MAX_PHOTO_CAPTION_LENGTH, {
    multiline: true,
  }).describe('Shown under the photo; empty or `null` clears it.'),
});
export type UpdatePhotoInput = z.infer<typeof updatePhotoSchema>;

/** `GET /profiles/{username}/photos`: pages of posts, newest first. */
export const postPhotosQuerySchema = z.object({
  cursor: z
    .uuid()
    .optional()
    .describe('`nextCursor` from the previous page; leave out for the newest.'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(20)
    .default(10)
    .describe('Posts per page; each has up to ten photos.'),
});
export type PostPhotosQuery = z.infer<typeof postPhotosQuerySchema>;
