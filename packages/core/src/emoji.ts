import { platform } from '@pletyvo/api-client/platform'
import { isReactionEmoji } from '@pletyvo/e2ee'

/** The reactions offered first, in this order, before the whole list. */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥'] as const

/** One emoji a reaction may be: the same rule the server and the encryption keep. */
export { isReactionEmoji }

/** One emoji of the picker's list, named in the reader's language. */
export interface EmojiEntry {
  emoji: string
  name: string
  tags: string[]
  /** Emojibase's group: 0 smileys and emotion … 9 flags (2, skin tone parts, is left out). */
  group: number
  /** Its variants of one skin tone each, lightest first, when it has them. */
  tones?: string[]
}

export type EmojiLanguage = 'en' | 'uk'

/** An emoji as the build leaves it in a list (`virtual:emoji/en`, `virtual:emoji/uk`): the tags are joined by spaces. */
export type EmojiRow = [emoji: string, name: string, tags: string, group: number, tones?: string[]]

export const emojiEntries = (rows: EmojiRow[]): EmojiEntry[] =>
  rows.map(([emoji, name, tags, group, tones]) => ({ emoji, name, tags: tags ? tags.split(' ') : [], group, ...(tones && { tones }) }))

/** Emojibase's groups, each with the emoji its tab shows (2, skin tone parts, is left out). */
export const EMOJI_GROUPS = [
  [0, '😀'],
  [1, '👋'],
  [3, '🐻'],
  [4, '🍔'],
  [5, '✈️'],
  [6, '⚽'],
  [7, '💡'],
  [8, '🔣'],
  [9, '🏳️'],
] as const

/** A hand without a skin tone, then in each, for where one is chosen. */
export const HANDS = ['✋', '✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿'] as const

const matches = (entry: EmojiEntry, words: string[]) =>
  words.every((word) => entry.name.toLocaleLowerCase().includes(word) || entry.tags.some((tag) => tag.toLocaleLowerCase().startsWith(word)))

/**
 * The emoji of `list` whose name has every word of `query` in it, or a tag
 * that starts with it; those found by `english`, the English list, too,
 * shown from `list`, so English words find emoji in any language. A name
 * that is the query comes first, then those that start with it.
 */
export function searchEmoji(list: EmojiEntry[], query: string, english?: EmojiEntry[]): EmojiEntry[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const found = new Set(list.filter((entry) => matches(entry, words)).map((entry) => entry.emoji))
  if (english && english !== list) for (const entry of english) if (matches(entry, words)) found.add(entry.emoji)
  const whole = words.join(' ')
  const rank = (entry: EmojiEntry) => {
    const name = entry.name.toLocaleLowerCase()
    return name === whole ? 0 : name.startsWith(whole) ? 1 : 2
  }
  return list.filter((entry) => found.has(entry.emoji)).sort((a, b) => rank(a) - rank(b))
}

const RECENT_LIMIT = 24

/** The emoji picked last under `key`, the newest first: emoji only, whatever storage holds. */
export function readRecentEmoji(key: string): string[] {
  try {
    const list: unknown = JSON.parse(platform().settings.get(key) ?? '[]')
    return Array.isArray(list) ? list.filter(isReactionEmoji).slice(0, RECENT_LIMIT) : []
  } catch {
    return []
  }
}

export function rememberEmoji(key: string, emoji: string): void {
  platform().settings.set(key, JSON.stringify([emoji, ...readRecentEmoji(key).filter((old) => old !== emoji)].slice(0, RECENT_LIMIT)))
}

const TONE_KEY = 'emoji-tone'

/** The skin tone picked on this device: 0 for none (yellow), 1–5 lightest to darkest. */
export function readTone(): number {
  const tone = Number(platform().settings.get(TONE_KEY))
  return Number.isInteger(tone) && tone >= 0 && tone <= 5 ? tone : 0
}

export function saveTone(tone: number): void {
  platform().settings.set(TONE_KEY, String(tone))
}

/** The emoji in skin tone `tone`, when it has one. */
export function toned(entry: EmojiEntry, tone: number): string {
  return (tone > 0 && entry.tones?.[tone - 1]) || entry.emoji
}
