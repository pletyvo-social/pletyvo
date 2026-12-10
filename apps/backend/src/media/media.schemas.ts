import { z } from 'zod';
import { optionalPlainText } from '../common/plain-text.js';
import { strictObject } from '../common/strict-object.js';
import {
  MAX_ALT_TEXT_LENGTH,
  MEDIA_KINDS,
  MEDIA_VARIANTS,
} from './media-options.js';

/** The form fields beside the file of `POST /media`. */
export const uploadSchema = strictObject({
  kind: z
    .enum(MEDIA_KINDS)
    .describe(
      'What it is for, which decides its sizes: avatar (400×400), cover (1500×500), post_image (up to 2048).',
    ),
  altText: optionalPlainText(MAX_ALT_TEXT_LENGTH, { multiline: true })
    .optional()
    .describe('Describes the picture for people who can’t see it.'),
});
export type UploadInput = z.infer<typeof uploadSchema>;

export const mediaIdSchema = z.uuid().describe('The picture’s id.');
export const variantSchema = z
  .enum(MEDIA_VARIANTS)
  .describe('full, or small for lists and previews.');

/** A picture's id to attach, or `null` to take it away. */
export const attachMediaSchema = (description: string) =>
  z.uuid().nullable().optional().describe(description);
