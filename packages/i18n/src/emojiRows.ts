import en from 'emojibase-data/en/compact.json' with { type: 'json' }
import uk from 'emojibase-data/uk/compact.json' with { type: 'json' }
import versions from 'emojibase-data/versions/emoji.json' with { type: 'json' }

/*
 * The emoji and their names, for the apps' build tools only: the web app's
 * Vite (apps/frontend/emoji-data.ts), and the phone app's Metro and Jest
 * (apps/mobile/emoji-lists.js). Each hands the app one language's list as
 * `virtual:emoji/en` or `virtual:emoji/uk`. The app itself never imports
 * this file: all that emojibase-data says would come along.
 */

/** The newest Emoji version offered: newer ones still show as empty boxes on many systems. */
const NEWEST_VERSION = 15.1
/** Emojibase's group of skin tones and hair parts, which are no emoji of their own. */
const COMPONENT_GROUP = 2
const TONES = ['1F3FB', '1F3FC', '1F3FD', '1F3FE', '1F3FF']

type CompactEmoji = {
  hexcode: string
  label: string
  unicode: string
  group?: number
  order?: number
  tags?: string[]
  skins?: { hexcode: string; unicode: string }[]
}

/** `tones` are the emoji's five variants of one skin tone each, lightest first. */
export type EmojiRow = [emoji: string, name: string, tags: string, group: number, tones?: string[]]

const lists: Record<'en' | 'uk', CompactEmoji[]> = { en, uk }
const tooNew = new Set(Object.entries(versions).flatMap(([version, hexcodes]) => (Number(version) > NEWEST_VERSION ? hexcodes : [])))

export const emojiLanguages = Object.keys(lists) as (keyof typeof lists)[]

/**
 * The emoji list of one language, cut down to what a picker uses: each emoji
 * in Unicode's order, with its name and its tags joined by spaces. Without
 * the skin tone parts, the lone regional indicator letters and emoji newer
 * than `NEWEST_VERSION`.
 */
export function emojiRows(language: keyof typeof lists): EmojiRow[] {
  return lists[language]
    .filter((emoji) => emoji.group !== undefined && emoji.group !== COMPONENT_GROUP && !tooNew.has(emoji.hexcode))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map(({ unicode, label, tags = [], group = 0, skins = [] }): EmojiRow => {
      // One tone throughout: of two people, the variant with both alike.
      const tones = TONES.flatMap((tone) => {
        const inTone = (hexcode: string) => hexcode.split('-').every((part) => !TONES.includes(part) || part === tone)
        return skins.find(({ hexcode }) => !tooNew.has(hexcode) && inTone(hexcode))?.unicode ?? []
      })
      const row = [unicode, label, tags.join(' '), group] as const
      return tones.length === TONES.length ? [...row, tones] : [...row]
    })
}
