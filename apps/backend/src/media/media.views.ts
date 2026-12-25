import { z } from 'zod';
import { PICTURE_KINDS } from './media-options.js';

/** The video a post's media is, when it isn't a picture. */
export const videoSchema = z
  .object({
    url: z.string().describe('The MP4 (H.264, AAC), at most 1080p.'),
    duration: z.number().describe('In seconds.'),
    size: z.number().int().describe('In bytes.'),
  })
  .meta({ id: 'Video' });

/** A picture where something shows one: an avatar, a cover, a post's images. */
export const imageSchema = z
  .object({
    id: z.uuid(),
    url: z.string().describe('The full-size WebP.'),
    smallUrl: z.string().describe('A small WebP, for lists and previews.'),
    width: z.number().int().describe('Of the full size, in pixels.'),
    height: z.number().int(),
    blurhash: z
      .string()
      .nullable()
      .describe('Draws a blurred placeholder while the picture loads.'),
    altText: z
      .string()
      .nullable()
      .describe('Describes the picture for people who can’t see it.'),
    video: videoSchema
      .optional()
      .describe(
        'Set in a post’s media when it is a video: the rest is then its poster, and its size in pixels.',
      ),
  })
  .meta({ id: 'Image' });
export type ImageView = z.infer<typeof imageSchema>;

/** An upload, as its owner sees it. */
export const mediaViewSchema = imageSchema
  .extend({
    kind: z.enum(PICTURE_KINDS),
    mime: z.string().describe('Of the stored files: `image/webp`.'),
    size: z.number().int().describe('Bytes of the full size.'),
    createdAt: z.date(),
  })
  .meta({ id: 'Media' });
export type MediaView = z.infer<typeof mediaViewSchema>;
