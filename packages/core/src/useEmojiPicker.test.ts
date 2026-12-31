import { device } from '@pletyvo/api-client/test/device'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { emojiEntries } from './emoji'
import { type EmojiLists, type EmojiPicker, useEmojiPicker } from './useEmojiPicker'

const english = emojiEntries([
  ['😀', 'grinning face', 'happy smile', 0],
  ['👋', 'waving hand', 'hello', 1, ['👋🏻', '👋🏼', '👋🏽', '👋🏾', '👋🏿']],
  ['🔥', 'fire', '', 5],
])
const list = emojiEntries([
  ['😀', 'широко всміхнене обличчя', 'радість', 0],
  ['👋', 'рука махає', 'привіт', 1, ['👋🏻', '👋🏼', '👋🏽', '👋🏾', '👋🏿']],
  ['🔥', 'вогонь', 'гаряче', 5],
])

let root: Root
let picker: EmojiPicker

type Ways = Parameters<typeof useEmojiPicker>[2]
function draw(lists: EmojiLists | undefined = { list, english }, username = 'olena', ways?: Ways) {
  const Probe = () => {
    picker = useEmojiPicker(lists, username, ways)
    return null
  }
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Probe)))
}
const shown = () => picker.shown.map(({ emoji }) => emoji)

beforeEach(() => draw())
afterEach(() => {
  act(() => root.unmount())
  device.reset()
})

describe('emojiEntries', () => {
  it('reads the rows of a built list', () => {
    expect(list[0]).toEqual({ emoji: '😀', name: 'широко всміхнене обличчя', tags: ['радість'], group: 0 })
    expect(list[1].tones).toHaveLength(5)
    expect(english[2].tags).toEqual([])
  })
})

describe('useEmojiPicker', () => {
  it('opens on the smileys, and on the recent ones once there are some', () => {
    expect(picker.tab).toBe(0)
    expect(picker.shown).toEqual([{ emoji: '😀', name: 'широко всміхнене обличчя' }])
    act(() => picker.picked('🔥'))
    act(() => root.unmount())
    draw()
    expect(picker.tab).toBe('recent')
    expect(picker.shown).toEqual([{ emoji: '🔥', name: 'вогонь' }])
  })

  it('opens on the recent ones only once there are `enough` of them to choose from', () => {
    act(() => picker.picked('🔥'))
    act(() => root.unmount())
    draw(undefined, undefined, { enough: 2 })
    expect(picker.tab).toBe(0)
    act(() => picker.picked('😀'))
    expect(picker.tab).toBe(0)
    act(() => root.unmount())
    draw(undefined, undefined, { enough: 2 })
    expect(picker.tab).toBe('recent')
  })

  it('keeps those of each account apart', () => {
    act(() => picker.picked('🔥'))
    act(() => root.unmount())
    draw(undefined, 'taras')
    expect(picker.tab).toBe(0)
    act(() => picker.openTab('recent'))
    expect(shown()).toEqual([])
  })

  it('puts the one picked first among the recent ones; with `still`, once their tab is opened again', () => {
    act(() => picker.openTab('recent'))
    act(() => picker.picked('😀'))
    act(() => picker.picked('🔥'))
    expect(shown()).toEqual(['🔥', '😀'])
    act(() => picker.picked('😀'))
    expect(shown()).toEqual(['😀', '🔥'])

    act(() => root.unmount())
    draw(undefined, undefined, { still: true })
    act(() => picker.picked('🔥'))
    expect(shown()).toEqual(['😀', '🔥'])
    act(() => picker.openTab('recent'))
    expect(shown()).toEqual(['🔥', '😀'])
  })

  it('looks through every group, by English words too', () => {
    act(() => picker.setQuery('fire'))
    expect(shown()).toEqual(['🔥'])
    act(() => picker.setQuery('нема такого'))
    expect(shown()).toEqual([])
    act(() => picker.openTab(1))
    expect(picker.query).toBe('')
    expect(shown()).toEqual(['👋'])
  })

  it('shows hands in the skin tone chosen, which stays on this device', () => {
    act(() => picker.openTab(1))
    act(() => picker.chooseTone(3))
    expect(shown()).toEqual(['👋🏽'])
    act(() => picker.setQuery('привіт'))
    expect(shown()).toEqual(['👋🏽'])
    act(() => root.unmount())
    draw()
    expect(picker.tone).toBe(3)
  })

  it('shows nothing until the lists are there', () => {
    act(() => root.unmount())
    const Probe = () => {
      picker = useEmojiPicker(undefined, 'olena')
      return null
    }
    root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Probe)))
    expect(picker.shown).toEqual([])
  })
})
