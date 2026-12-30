import { device } from '@pletyvo/api-client/test/device'
import { afterEach, describe, expect, it } from 'vitest'
import { type EmojiEntry, isReactionEmoji, QUICK_REACTIONS, readRecentEmoji, readTone, rememberEmoji, saveTone, searchEmoji, toned } from './emoji'

afterEach(() => device.reset())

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

describe('searchEmoji', () => {
  const entry = (emoji: string, name: string, tags: string[] = []): EmojiEntry => ({ emoji, name, tags, group: 0 })
  const uk = [entry('🚒', 'пожежна машина', ['вогонь']), entry('🔥', 'вогонь', ['гаряче']), entry('❤️‍🔥', 'серце у вогні')]
  const en = [entry('❤️‍🔥', 'heart on fire'), entry('🚒', 'fire engine', ['truck']), entry('🔥', 'fire', ['burn', 'hot'])]
  const found = (...args: Parameters<typeof searchEmoji>) => searchEmoji(...args).map(({ emoji }) => emoji)

  it('finds by any part of the name or the start of a tag, the name itself first, then names it starts', () => {
    expect(found(en, 'fire')).toEqual(['🔥', '🚒', '❤️‍🔥'])
    expect(found(en, ' Heart  FI ')).toEqual(['❤️‍🔥'])
    expect(found(en, 'tru')).toEqual(['🚒'])
    expect(found(en, 'ruck')).toEqual([])
    expect(found(en, '   ')).toEqual([])
  })

  it('finds by English words among names in another language, shown in that one', () => {
    expect(found(uk, 'вогонь')).toEqual(['🔥', '🚒'])
    expect(found(uk, 'hot')).toEqual([])
    expect(searchEmoji(uk, 'hot', en)).toEqual([uk[1]])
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
    device.settings.set('k', '{')
    expect(readRecentEmoji('k')).toEqual([])
  })

  it('reads only emoji from storage: no text, several emoji or a custom shortcode', () => {
    device.settings.set('k', JSON.stringify(['🔥', 'nice', '👍👍', ':blob:', '', 7, null, ['👍'], '👍🏽']))
    expect(readRecentEmoji('k')).toEqual(['🔥', '👍🏽'])
  })
})

describe('skin tone', () => {
  it('is none until one is saved, and gives the toned variant', () => {
    expect(readTone()).toBe(0)
    saveTone(3)
    expect(readTone()).toBe(3)
    const thumbs: EmojiEntry = { emoji: '👍', name: 'thumbs up', tags: [], group: 1, tones: ['👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿'] }
    expect(toned(thumbs, 3)).toBe('👍🏽')
    expect(toned(thumbs, 0)).toBe('👍')
    expect(toned({ emoji: '🔥', name: 'fire', tags: [], group: 5 }, 3)).toBe('🔥')
  })
})
