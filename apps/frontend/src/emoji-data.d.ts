/** The emoji list of one language, as `emoji-data.ts` builds it. */
declare module 'virtual:emoji/*' {
  const rows: [emoji: string, name: string, tags: string, group: number, tones?: string[]][]
  export default rows
}
