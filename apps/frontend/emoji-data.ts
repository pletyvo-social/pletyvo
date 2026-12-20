import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { Plugin } from 'vite'

/** The modules the app imports: `virtual:emoji/en`, `virtual:emoji/uk`. */
const PREFIX = 'virtual:emoji/'
const LANGUAGES = new Set(['en', 'uk'])
/** The newest Emoji version offered: newer ones still show as empty boxes on many systems. */
const NEWEST_VERSION = 15.1
/** Emojibase's group of skin tones and hair parts, which are no emoji of their own. */
const COMPONENT_GROUP = 2
const TONES = ['1F3FB', '1F3FC', '1F3FD', '1F3FE', '1F3FF']

interface CompactEmoji {
  hexcode: string
  label: string
  unicode: string
  group?: number
  order?: number
  tags?: string[]
  skins?: CompactEmoji[]
}

/**
 * The emoji list of one language, from emojibase-data, cut down at build
 * time to what the picker uses: each emoji in Unicode's order as
 * `[emoji, name, tags joined by spaces, group, tones?]`, where `tones` are
 * its five variants of one skin tone each, lightest first. Without the
 * skin tone parts, the lone regional indicator letters and emoji newer
 * than `NEWEST_VERSION`. Bundled with the app, loaded when the picker opens.
 */
export function emojiData(): Plugin {
  const require = createRequire(import.meta.url)
  const read = <T>(file: string): T => JSON.parse(readFileSync(require.resolve(`emojibase-data/${file}`), 'utf8')) as T
  return {
    name: 'pletyvo-emoji-data',
    resolveId(id) {
      return id.startsWith(PREFIX) ? '\0' + id : undefined
    },
    load(id) {
      if (!id.startsWith('\0' + PREFIX)) return undefined
      const language = id.slice(PREFIX.length + 1)
      if (!LANGUAGES.has(language)) throw new Error(`No emoji list for “${language}”`)
      const versions = read<Record<string, string[]>>('versions/emoji.json')
      const tooNew = new Set(
        Object.entries(versions)
          .filter(([version]) => Number(version) > NEWEST_VERSION)
          .flatMap(([, hexcodes]) => hexcodes),
      )
      const rows = read<CompactEmoji[]>(`${language}/compact.json`)
        .filter((emoji) => emoji.group !== undefined && emoji.group !== COMPONENT_GROUP && !tooNew.has(emoji.hexcode))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map((emoji) => {
          // One tone throughout: of two people, the variant with both alike.
          const tones = TONES.map(
            (tone) =>
              emoji.skins?.find(
                (skin) => !tooNew.has(skin.hexcode) && skin.hexcode.split('-').every((part) => !TONES.includes(part) || part === tone),
              )?.unicode,
          )
          const row = [emoji.unicode, emoji.label, (emoji.tags ?? []).join(' '), emoji.group]
          return tones.every(Boolean) ? [...row, tones] : row
        })
      return `export default ${JSON.stringify(rows)}`
    },
  }
}
