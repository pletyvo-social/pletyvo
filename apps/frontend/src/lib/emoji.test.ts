import { afterEach, describe, expect, it, vi } from 'vitest'
import { isReactionEmoji, loadEmoji, QUICK_REACTIONS, readRecentEmoji, readTone, rememberEmoji, saveTone, searchEmoji, toned } from './emoji'

afterEach(() => localStorage.clear())

describe('isReactionEmoji', () => {
  it.each(['👍', '❤️', '🏳️‍🌈', '👩🏽‍❤️‍💋‍👨🏿'])('takes %s', (emoji) => expect(isReactionEmoji(emoji)).toBe(true))
  it.each(['a', '👍👍', ':blob:', '', '❤'])('refuses %j', (value) => expect(isReactionEmoji(value)).toBe(false))
})

describe('QUICK_REACTIONS', () => {
  it('are the six, in order, each a reaction', () => {
    expect(QUICK_REACTIONS).toEqual(['👍', '❤️', '😂', '😮', '😢', '🔥'])
    expect(QUICK_REACTIONS.every(isReactionEmoji)).toBe(true)
  })
})

describe('loadEmoji and searchEmoji', () => {
  it('loads each language once, in Unicode’s order, with no skin tone parts', async () => {
    const en = await loadEmoji('en')
    expect(await loadEmoji('en')).toBe(en)
    expect(en[0].emoji).toBe('😀')
    expect(en.some((entry) => entry.emoji === '🏻')).toBe(false)
    expect(en.find((entry) => entry.emoji === '👍')?.tones).toHaveLength(5)
    expect(en.find((entry) => entry.emoji === '🔥')?.tones).toBeUndefined()
  })

  // Whatever the picker offers must be a reaction the server and devices take.
  it('offers only emoji a reaction may be, in every language and skin tone', async () => {
    for (const language of ['en', 'uk'] as const) {
      const offered = (await loadEmoji(language)).flatMap((entry) => [entry.emoji, ...(entry.tones ?? [])])
      expect(offered.length).toBeGreaterThan(1800)
      expect(offered.filter((emoji) => !isReactionEmoji(emoji))).toEqual([])
    }
  })

  // Safari 16 and Firefox before 116 have no `v` flag: the rougher rule
  // there must still take everything the picker offers.
  it('offers only emoji the rule takes where RegExp has no v flag too', async () => {
    const offered = (await Promise.all([loadEmoji('en'), loadEmoji('uk')])).flat().flatMap((entry) => [entry.emoji, ...(entry.tones ?? [])])
    const Real = RegExp
    vi.stubGlobal(
      'RegExp',
      new Proxy(Real, {
        construct: (target, args: [string, string?]) => {
          if (args[1]?.includes('v')) throw new SyntaxError('Invalid regular expression flags')
          return new target(...args)
        },
      }),
    )
    vi.resetModules()
    try {
      const rough = await import('@pletyvo/e2ee')
      expect(offered.filter((emoji) => !rough.isReactionEmoji(emoji))).toEqual([])
      expect(['nice', '👍👍', '', ':blob:'].filter(rough.isReactionEmoji)).toEqual([])
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })

  it('finds 🔥 by “fire” in English, by its Ukrainian name, and by English among Ukrainian names', async () => {
    const [en, uk] = await Promise.all([loadEmoji('en'), loadEmoji('uk')])
    expect(searchEmoji(en, 'fire')[0].emoji).toBe('🔥')
    expect(searchEmoji(uk, 'вогонь')[0].emoji).toBe('🔥')
    const found = searchEmoji(uk, 'fire', en)
    expect(found.map((entry) => entry.emoji)).toContain('🔥')
    // Shown with its Ukrainian name.
    expect(found.find((entry) => entry.emoji === '🔥')?.name).toBe('вогонь')
    expect(searchEmoji(en, '   ')).toEqual([])
  })
})

describe('recent emoji', () => {
  it('keeps 24, the newest first, each once', () => {
    for (let n = 0; n < 30; n++) rememberEmoji('k', String.fromCodePoint(0x1f600 + n))
    rememberEmoji('k', '😃')
    const recent = readRecentEmoji('k')
    expect(recent).toHaveLength(24)
    expect(recent[0]).toBe('😃')
    expect(new Set(recent).size).toBe(24)
  })

  it('reads nothing from broken storage', () => {
    localStorage.setItem('k', '{')
    expect(readRecentEmoji('k')).toEqual([])
  })

  it('reads only emoji from storage: no text, several emoji or a custom shortcode', () => {
    localStorage.setItem('k', JSON.stringify(['🔥', 'nice', '👍👍', ':blob:', '', 7, null, ['👍'], '👍🏽']))
    expect(readRecentEmoji('k')).toEqual(['🔥', '👍🏽'])
  })
})

describe('skin tone', () => {
  it('is none until one is saved, and gives the toned variant', async () => {
    expect(readTone()).toBe(0)
    saveTone(3)
    expect(readTone()).toBe(3)
    const en = await loadEmoji('en')
    const thumbs = en.find((entry) => entry.emoji === '👍')!
    expect(toned(thumbs, 3)).toBe('👍🏽')
    expect(toned(thumbs, 0)).toBe('👍')
    expect(toned(en.find((entry) => entry.emoji === '🔥')!, 3)).toBe('🔥')
  })
})
