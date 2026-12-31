import { emojiEntries, type EmojiEntry, type EmojiLanguage, type EmojiRow } from '@pletyvo/core/emoji'

const lists = new Map<EmojiLanguage, EmojiEntry[]>()

/** The emoji of a language, in Unicode's order (emoji-lists.js). Only read once someone wants to pick one: there are 1,900. */
export function emojiList(language: EmojiLanguage): EmojiEntry[] {
  let list = lists.get(language)
  if (!list) {
    // The bundler needs both names as they are.
    const rows: EmojiRow[] = language === 'uk' ? require('virtual:emoji/uk') : require('virtual:emoji/en')
    lists.set(language, (list = emojiEntries(rows)))
  }
  return list
}
