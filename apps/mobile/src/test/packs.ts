import type { Pack, Packs, Sticker } from '@pletyvo/types'

/* Sticker packs of the server that server.ts plays. */

export const stickerIn = (id: string, caption: string | null = null): Sticker => ({
  ...{ id, caption, packId: null },
  url: `https://pletyvo.net.ua/media/${id}.webp`,
  smallUrl: `https://pletyvo.net.ua/media/${id}-small.webp`,
})

/** A pack of Olena's with these stickers, for everyone. */
export const packOf = (id: string, name: string, stickers: Sticker[] = [stickerIn(`${id}-1`)], more: Partial<Pack> = {}): Pack => ({
  ...{ id, name, stickers, owner: 'olena', visibility: 'public', mine: true, canEdit: true, inCollection: false },
  ...{ available: true, deleted: false },
  ...more,
})

/** A pack of Taras's, which Olena has in her collection. */
export const collected = (id: string, name: string, more: Partial<Pack> = {}): Pack =>
  packOf(id, name, undefined, { owner: 'taras', mine: false, canEdit: false, inCollection: true, ...more })

export const packsOf = (packs: Pack[], limit = 0): Packs => ({ limit, packs })
