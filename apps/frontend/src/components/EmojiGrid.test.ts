import { rememberEmoji, saveTone } from '@pletyvo/core/emoji'
import { MyProfileContext, type MyProfileStore } from '@pletyvo/core/myProfile'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { EmojiGrid } from './EmojiGrid'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await i18n.changeLanguage('en')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  localStorage.clear()
})

const signedIn = (username: string) => ({ profile: { username } }) as unknown as MyProfileStore

/** Renders the grid for `username`, signed in, and waits until its list has loaded. */
async function draw(onPick = vi.fn(), username = 'olena') {
  await act(async () => root.render(createElement(MyProfileContext, { value: signedIn(username) }, createElement(EmojiGrid, { onPick }))))
  await vi.waitFor(() => expect(container.querySelector('[data-emoji]')).not.toBeNull())
  return onPick
}
const shown = () => [...container.querySelectorAll<HTMLButtonElement>('[data-emoji]')].map((button) => button.dataset.emoji)
const tab = (name: string) => container.querySelector<HTMLButtonElement>(`[role="tab"][aria-label="${name}"]`)!

describe('EmojiGrid', () => {
  // A browser may be shared: what one person picked, for a message too, is theirs.
  it('keeps the recent emoji of each account apart', async () => {
    const onPick = await draw()
    act(() => container.querySelector<HTMLButtonElement>('[data-emoji="😀"]')!.click())
    expect(onPick).toHaveBeenCalledWith('😀')
    expect(JSON.parse(localStorage.getItem('recent-emoji:olena')!)).toEqual(['😀'])
    act(() => root.unmount())
    root = createRoot(container)
    await draw(vi.fn(), 'taras')
    expect(tab('Recent').getAttribute('aria-selected')).toBe('false')
    expect(shown()[0]).toBe('😀')
    act(() => tab('Recent').click())
    expect(shown()).toEqual([])
  })

  it('shows the recent emoji first, then a tab for each group', async () => {
    rememberEmoji('recent-emoji:olena', '🔥')
    rememberEmoji('recent-emoji:olena', '👍🏽')
    await draw()

    expect(tab('Recent').getAttribute('aria-selected')).toBe('true')
    expect(shown()).toEqual(['👍🏽', '🔥'])
    expect([...container.querySelectorAll('[role="tab"]')].map((each) => each.getAttribute('aria-label'))).toEqual([
      'Recent',
      'Smileys and emotion',
      'People and body',
      'Animals and nature',
      'Food and drink',
      'Travel and places',
      'Activities',
      'Objects',
      'Symbols',
      'Flags',
    ])
  })

  it('opens on the smileys without recent emoji, and shows a group by its tab', async () => {
    await draw()
    expect(shown()[0]).toBe('😀')
    act(() => tab('Food and drink').click())
    expect(shown()).toContain('🍔')
    expect(shown()).not.toContain('😀')
  })

  it('picks the emoji in the saved skin tone, and remembers it', async () => {
    saveTone(3)
    const onPick = await draw()
    act(() => tab('People and body').click())
    const thumbs = container.querySelector<HTMLButtonElement>('[data-emoji="👍🏽"]')!
    act(() => thumbs.click())

    expect(onPick).toHaveBeenCalledWith('👍🏽')
    act(() => tab('Recent').click())
    expect(shown()).toEqual(['👍🏽'])
  })

  it('finds emoji by name', async () => {
    await draw()
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'fire')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(shown()[0]).toBe('🔥')
  })
})
