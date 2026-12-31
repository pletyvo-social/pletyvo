/** The emoji list of one language, as `emoji-data.ts` hands it over. */
declare module 'virtual:emoji/*' {
  import type { EmojiRow } from '@pletyvo/core/emoji'
  const rows: EmojiRow[]
  export default rows
}
