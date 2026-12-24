import { z } from 'zod';
import { imageSchema } from '../media/media.views.js';
export const stickerSchema = imageSchema
  .extend({
    packId: z
      .uuid()
      .nullable()
      .describe('Null for one from a pack on another server: it opens none.'),
    caption: z.string().nullable(),
  })
  .meta({ id: 'Sticker' });
export type StickerView = z.infer<typeof stickerSchema>;
export const packSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    owner: z.string(),
    visibility: z.enum(['public', 'friends', 'private', 'members']),
    canEdit: z.boolean(),
    mine: z.boolean(),
    inCollection: z.boolean(),
    available: z.boolean(),
    deleted: z.boolean(),
    stickers: z.array(stickerSchema),
  })
  .meta({ id: 'StickerPack' });
export const packsSchema = z
  .object({ limit: z.number(), packs: z.array(packSchema) })
  .meta({ id: 'StickerPacks' });
export type PackView = z.infer<typeof packSchema>;
