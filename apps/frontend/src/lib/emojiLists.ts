import type { EmojiEntry, EmojiLanguage } from '@pletyvo/core/emoji'

const loaded = new Map<EmojiLanguage, Promise<EmojiEntry[]>>()

/**
 * The emoji list of a language, in Unicode's order: bundled with the app
 * (emoji-data.ts) and loaded the first time it's asked for.
 */
export function loadEmoji(language: EmojiLanguage): Promise<EmojiEntry[]> {
  let list = loaded.get(language)
  if (!list) {
    const module = language === 'uk' ? import('virtual:emoji/uk') : import('virtual:emoji/en')
    list = module.then(({ default: rows }) =>
      rows.map(([emoji, name, tags, group, tones]) => ({ emoji, name, tags: tags ? tags.split(' ') : [], group, ...(tones && { tones }) })),
    )
    // Failed, it's tried again the next time.
    list.catch(() => loaded.delete(language))
    loaded.set(language, list)
  }
  return list
}
