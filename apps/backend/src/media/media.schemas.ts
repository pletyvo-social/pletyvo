import { z } from 'zod';
import { optionalPlainText } from '../common/plain-text.js';
import { strictObject } from '../common/strict-object.js';
import { MAX_ALT_TEXT_LENGTH, PICTURE_KINDS } from './media-options.js';
import { variantKeySchema, videoKeySchema } from './media-storage.js';
import { opaqueKeySchema } from './opaque-files.js';

/** The form fields beside the file of `POST /media`. */
export const uploadSchema = strictObject({
  kind: z
    .enum(PICTURE_KINDS)
    .describe(
      'What it is for, which decides its sizes: avatar (up to 1200, uncropped; 96×96 small), cover (1500×500), post_image (up to 2048), sticker (PNG, GIF or WebP up to 512 × 512 and 512 KiB).',
    ),
  altText: optionalPlainText(MAX_ALT_TEXT_LENGTH, { multiline: true })
    .optional()
    .describe('Describes the picture for people who can’t see it.'),
});
export type UploadInput = z.infer<typeof uploadSchema>;

/** `/media/*key`: the router hands over the path's segments. */
export const fileKeyParamSchema = z
  .preprocess(
    (segments) => (Array.isArray(segments) ? segments.join('/') : segments),
    z.union([variantKeySchema, videoKeySchema, opaqueKeySchema]),
  )
  .describe(
    'The file’s key: `{kind}/{id in folders of three}/{variant}/{token}.webp` for a picture, `post_videos/{id in folders of three}/video/{token}.mp4` for a video, `e2ee/{32 hex digits in folders of three}/{32 hex digits}` for an encrypted file of a message (older ones: `e2ee/{64 hex digits}`).',
  );

/** A picture's id to attach, or `null` to take it away. */
export const attachMediaSchema = (description: string) =>
  z.uuid().nullable().optional().describe(description);
