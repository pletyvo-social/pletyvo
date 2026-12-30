import type { Likes } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLiked } from './posts'
import { useLike } from './useLike'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./posts', () => ({ setLiked: vi.fn() }))

type Shown = ReturnType<typeof useLike>

describe('useLike', () => {
  let host: HTMLDivElement
  let root: Root
  let shown: Shown

  function Probe({ id, initial }: { id: string; initial: Likes }) {
    shown = useLike(id, initial)
    return null
  }
  const render = (id: string, initial: Likes) => act(() => root.render(createElement(Probe, { id, initial })))

  beforeEach(() => {
    host = document.createElement('div')
    root = createRoot(host)
    vi.mocked(setLiked).mockReset()
  })
  afterEach(() => act(() => root.unmount()))

  it('starts over for another id, ignoring what the old one still reports', async () => {
    let fail: () => void = () => {}
    vi.mocked(setLiked).mockImplementation(() => new Promise((_, reject) => (fail = () => reject(new Error('no')))))
    render('a', { count: 1, liked: false })
    act(() => shown.toggle())
    expect(shown).toMatchObject({ count: 2, liked: true })

    render('b', { count: 9, liked: true })
    expect(shown).toMatchObject({ count: 9, liked: true, failed: false })

    await act(async () => fail())
    expect(shown).toMatchObject({ count: 9, liked: true, failed: false })
  })

  it('keeps one queue for a post across a remount, so an old request cannot undo a newer click', async () => {
    const sent: { liked: boolean; settle: () => void }[] = []
    vi.mocked(setLiked).mockImplementation(
      (_id, liked) =>
        new Promise((resolve) => {
          sent.push({ liked, settle: () => resolve({ count: liked ? 2 : 1, liked }) })
        }),
    )
    const initial = { count: 1, liked: false }
    render('a', initial)
    act(() => shown.toggle()) // like: sent, pending
    act(() => shown.toggle()) // unlike: queued behind it

    act(() => root.render(null)) // the card is hidden...
    render('a', initial) // ...and shown again, from the unchanged post
    expect(shown).toMatchObject({ count: 1, liked: false })
    act(() => shown.toggle()) // like again
    expect(shown).toMatchObject({ count: 2, liked: true })

    await act(async () => sent[0].settle())
    // The queue sends only the last wish, not the stale unlike.
    expect(sent.map((s) => s.liked)).toEqual([true])
    expect(shown).toMatchObject({ count: 2, liked: true })
    expect(vi.mocked(setLiked)).toHaveBeenCalledTimes(1)
  })

  it('settles an unlike the server answered with no body as not liked, with no error', async () => {
    vi.mocked(setLiked).mockResolvedValue(undefined)
    render('a', { count: 3, liked: true })
    await act(async () => shown.toggle())
    expect(shown).toMatchObject({ count: 2, liked: false, failed: false })
  })
})
