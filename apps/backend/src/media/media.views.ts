import { z } from 'zod';
import { MEDIA_KINDS } from './media-options.js';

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
  })
  .meta({ id: 'Image' });
export type ImageView = z.infer<typeof imageSchema>;

/** An upload, as its owner sees it. */
export const mediaViewSchema = imageSchema
  .extend({
    kind: z.enum(MEDIA_KINDS),
    mime: z.string().describe('Of the stored files: `image/webp`.'),
    size: z.number().int().describe('Bytes of the full size.'),
    createdAt: z.date(),
  })
  .meta({ id: 'Media' });
export type MediaView = z.infer<typeof mediaViewSchema>;
