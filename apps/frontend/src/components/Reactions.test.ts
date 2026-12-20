import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { ReactionChips } from './Reactions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('ReactionChips', () => {
  let host: HTMLDivElement
  let root: Root
  const items = [
    { emoji: '👍', count: 12, mine: false },
    { emoji: '😂', count: 1, mine: true },
  ]

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.useRealTimers()
  })

  const chip = () => host.querySelector<HTMLButtonElement>('button')!

  it('opens who reacted on a long press, and gives no reaction for it', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    const onWho = vi.fn()
    act(() => root.render(createElement(ReactionChips, { items, onToggle, onWho })))
    act(() => {
      chip().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      vi.advanceTimersByTime(500)
    })
    expect(onWho).toHaveBeenCalledOnce()
    act(() => {
      chip().dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      chip().click()
    })
    expect(onToggle).not.toHaveBeenCalled()
  })

  it('reacts on a short tap', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    const onWho = vi.fn()
    act(() => root.render(createElement(ReactionChips, { items, onToggle, onWho })))
    act(() => {
      chip().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      vi.advanceTimersByTime(200)
      chip().dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      chip().click()
      vi.advanceTimersByTime(500)
    })
    expect(onToggle).toHaveBeenCalledWith('👍')
    expect(onWho).not.toHaveBeenCalled()
  })

  it('names the first ten who gave an emoji, and how many more', async () => {
    const names = Array.from({ length: 11 }, (_, n) => ({ name: `P${n + 1}`, emoji: '👍' }))
    act(() => root.render(createElement(ReactionChips, { items, onToggle: () => {}, who: async () => names })))
    await act(async () => chip().dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
    expect(chip().title).toBe('P1, P2, P3, P4, P5, P6, P7, P8, P9, P10 and 2 more')
  })

  const hover = (button: HTMLButtonElement) => act(async () => button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
  const chipOf = (emoji: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.startsWith(emoji))!

  it('asks again who reacted once the reactions changed, and shows no names from before', async () => {
    const who = vi.fn(async () => [{ name: 'Olena', emoji: '😂' }])
    act(() => root.render(createElement(ReactionChips, { items, onToggle: () => {}, who })))
    await hover(chipOf('😂'))
    expect(chipOf('😂').title).toBe('Olena')
    // Olena picked another emoji: what was known no longer says who gave which.
    const changed = [
      { emoji: '👍', count: 12, mine: false },
      { emoji: '🔥', count: 1, mine: true },
    ]
    who.mockResolvedValue([{ name: 'Olena', emoji: '🔥' }])
    act(() => root.render(createElement(ReactionChips, { items: changed, onToggle: () => {}, who })))
    expect(chipOf('🔥').title).toBe('')
    await hover(chipOf('🔥'))
    expect(who).toHaveBeenCalledTimes(2)
    expect(chipOf('🔥').title).toBe('Olena')
  })

  it('tries again after a failed ask, and gives no title to a chip none of the names gave', async () => {
    const who = vi.fn<() => Promise<{ name: string; emoji: string }[]>>().mockRejectedValueOnce(new Error('offline'))
    act(() => root.render(createElement(ReactionChips, { items, onToggle: () => {}, who })))
    await hover(chipOf('👍'))
    expect(chipOf('👍').title).toBe('')
    who.mockResolvedValue([{ name: 'Olena', emoji: '😂' }])
    await hover(chipOf('👍'))
    expect(who).toHaveBeenCalledTimes(2)
    // The newest 50 named nobody of the twelve who gave 👍: no " and 12 more" alone.
    expect(chipOf('👍').title).toBe('')
    expect(chipOf('😂').title).toBe('Olena')
  })
})
