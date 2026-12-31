import { emojiLanguages, emojiRows } from '@pletyvo/i18n/emoji-rows'
import type { Plugin } from 'vite'

/** The modules the app imports: `virtual:emoji/en`, `virtual:emoji/uk`. */
const PREFIX = 'virtual:emoji/'

/** The emoji list of each language, as a module that is bundled with the app and loaded when the picker opens. */
export function emojiData(): Plugin {
  return {
    name: 'pletyvo-emoji-data',
    resolveId(id) {
      return id.startsWith(PREFIX) ? '\0' + id : undefined
    },
    load(id) {
      if (!id.startsWith('\0' + PREFIX)) return undefined
      const language = emojiLanguages.find((one) => one === id.slice(PREFIX.length + 1))
      if (!language) throw new Error(`No emoji list at “${id.slice(1)}”`)
      return `export default ${JSON.stringify(emojiRows(language))}`
    },
  }
}
