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
    const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(list) ? list.filter(isReactionEmoji).slice(0, RECENT_LIMIT) : []
  } catch {
    return []
  }
}

export function rememberEmoji(key: string, emoji: string): void {
  try {
    localStorage.setItem(key, JSON.stringify([emoji, ...readRecentEmoji(key).filter((old) => old !== emoji)].slice(0, RECENT_LIMIT)))
  } catch {
    /* Storage may be disabled. */
  }
}

const TONE_KEY = 'emoji-tone'

/** The skin tone picked on this device: 0 for none (yellow), 1–5 lightest to darkest. */
export function readTone(): number {
  try {
    const tone = Number(localStorage.getItem(TONE_KEY))
    return Number.isInteger(tone) && tone >= 0 && tone <= 5 ? tone : 0
  } catch {
    return 0
  }
}

export function saveTone(tone: number): void {
  try {
    localStorage.setItem(TONE_KEY, String(tone))
  } catch {
    /* Storage may be disabled. */
  }
}

/** The emoji in skin tone `tone`, when it has one. */
export function toned(entry: EmojiEntry, tone: number): string {
  return (tone > 0 && entry.tones?.[tone - 1]) || entry.emoji
}
