import { z } from 'zod';
import { imageSchema } from '../media/media.views.js';

/** An album in a list. */
export const albumSummarySchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    description: z.string().nullable(),
    cover: imageSchema
      .nullable()
      .describe('The photo chosen for it, else its newest; null when empty.'),
    previews: z
      .array(imageSchema)
      .describe('Up to three photos for a preview: the cover first.'),
    photoCount: z.number().int(),
    createdAt: z.date(),
    updatedAt: z.date().describe('When the album or its photos last changed.'),
  })
  .meta({ id: 'AlbumSummary' });
export type AlbumSummary = z.infer<typeof albumSummarySchema>;

/** A photo in an album. */
export const albumPhotoSchema = z
  .object({
    image: imageSchema,
    caption: z.string().nullable(),
    addedAt: z.date(),
  })
  .meta({ id: 'AlbumPhoto' });
export type AlbumPhotoView = z.infer<typeof albumPhotoSchema>;

/** An album with its photos, oldest first. */
export const albumViewSchema = albumSummarySchema
  .extend({
    owner: z.object({
      username: z.string(),
      handle: z.string(),
      displayName: z.string().nullable(),
    }),
    isOwner: z.boolean().describe('Whether the viewer may change it.'),
    coverChosen: z
      .boolean()
      .describe(
        'Whether its owner chose the cover; false while its newest photo stands in.',
      ),
    photos: z.array(albumPhotoSchema).describe('All of them, oldest first.'),
  })
  .meta({ id: 'Album' });
export type AlbumView = z.infer<typeof albumViewSchema>;

/** `GET /profiles/{username}/albums`. */
export const albumListSchema = z
  .object({
    items: z.array(albumSummarySchema).describe('Recently changed first.'),
    fromPosts: z
      .object({
        photoCount: z.number().int(),
        previews: z.array(imageSchema),
      })
      .describe(
        'Pictures in the person’s own posts on their wall that the viewer may see.',
      ),
    recent: z
      .array(
        z
          .object({
            image: imageSchema,
            albumId: z
              .uuid()
              .nullable()
              .describe('The album it is in; null for a post’s picture.'),
            postId: z
              .uuid()
              .nullable()
              .describe('The post it is in; null for an album’s photo.'),
            caption: z
              .string()
              .nullable()
              .describe('Its caption in the album; null for a post’s picture.'),
            at: z
              .date()
              .describe('When it was added to its album, or its post written.'),
          })
          .meta({ id: 'RecentPhoto' }),
      )
      .describe(
        'The newest few photos, from the albums and those posts together: the newest first.',
      ),
    canCreate: z
      .boolean()
      .describe('Whether the viewer may add an album here.'),
  })
  .meta({ id: 'AlbumList' });
export type AlbumList = z.infer<typeof albumListSchema>;

/** A picture from a post. */
export const postPhotoSchema = z
  .object({
    image: imageSchema,
    postId: z.uuid(),
    createdAt: z.date().describe('When the post was written.'),
  })
  .meta({ id: 'PostPhoto' });

export const postPhotoPageSchema = z
  .object({
    items: z.array(postPhotoSchema).describe('Newest post first, in order.'),
    nextCursor: z
      .uuid()
      .nullable()
      .describe('Pass as `cursor` for the next page; null on the last one.'),
  })
  .meta({ id: 'PostPhotoPage' });
export type PostPhotoPage = z.infer<typeof postPhotoPageSchema>;
