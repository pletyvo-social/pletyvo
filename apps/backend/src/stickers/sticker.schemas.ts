import { z } from 'zod';
import { plainText, optionalPlainText } from '../common/plain-text.js';
import { strictObject } from '../common/strict-object.js';
export const idSchema = z.uuid();
export const packInput = strictObject({
  name: plainText(64),
  visibility: z.enum(['public', 'friends', 'private']).optional(),
  stickers: z
    .array(
      strictObject({
        id: z.uuid().optional(),
        mediaId: z.uuid().optional(),
        caption: optionalPlainText(100).optional(),
      }).refine((s) => !!s.id !== !!s.mediaId),
    )
    .min(1),
});
export type PackInput = z.infer<typeof packInput>;
export const orderSchema = strictObject({ packIds: z.array(z.uuid()) });
export const listSchema = strictObject({
  group: z.string().max(30).optional(),
});
export const sizeSchema = strictObject({
  size: z.enum(['full', 'small']).optional(),
});
export const reasonSchema = strictObject({
  reason: optionalPlainText(500).optional(),
});
