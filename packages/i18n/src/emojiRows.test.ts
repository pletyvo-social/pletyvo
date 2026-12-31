import versions from 'emojibase-data/versions/emoji.json' with { type: 'json' }
import { describe, expect, it } from 'vitest'
import { emojiRows } from './emojiRows'

const [en, uk] = [emojiRows('en'), emojiRows('uk')]
const row = (rows: typeof en, emoji: string) => rows.find(([one]) => one === emoji)

describe('the emoji lists', () => {
  it('have the same emoji in the same order, each named in its own language', () => {
    expect(uk.map(([emoji]) => emoji)).toEqual(en.map(([emoji]) => emoji))
    expect(en.length).toBeGreaterThan(1800)
    expect(row(en, '🐈')).toEqual(['🐈', 'cat', expect.stringContaining('pet'), 3])
    expect(row(uk, '🐈')).toEqual(['🐈', 'кіт', expect.stringContaining('тварина'), 3])
  })

  it('have the five skin tones of an emoji that has them, lightest first', () => {
    expect(row(en, '👋')?.[4]).toEqual(['👋🏻', '👋🏼', '👋🏽', '👋🏾', '👋🏿'])
    // Of two people, those with both alike.
    expect(row(en, '🧑‍🤝‍🧑')?.[4]?.[0]).toBe('🧑🏻‍🤝‍🧑🏻')
    expect(row(en, '😀')).toHaveLength(4)
  })

  it('leave out what is no emoji of its own, and what is too new for many systems', () => {
    const groups = new Set(en.map(([, , , group]) => group))
    expect([...groups]).toEqual([0, 1, 3, 4, 5, 6, 7, 8, 9])
    expect(row(en, '🇦')).toBeUndefined()
    const codes = new Set(en.map(([emoji]) => [...emoji].map((char) => char.codePointAt(0)!.toString(16).toUpperCase()).join('-')))
    const newer = Object.entries(versions).flatMap(([version, codepoints]) => (Number(version) > 15.1 ? codepoints : []))
    expect(newer.length).toBeGreaterThan(0)
    expect(newer.filter((code) => codes.has(code))).toEqual([])
  })
})
