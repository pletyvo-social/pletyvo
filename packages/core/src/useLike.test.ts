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

  describe('of a post that a list draws again', () => {
    const answerWith = (likes: Likes) => vi.mocked(setLiked).mockResolvedValue(likes)
    /** The row goes, and comes back with the same post. */
    const again = async (initial: Likes) => {
      act(() => root.render(null))
      render('a', initial)
    }

    it('goes on from what became of it', async () => {
      const post = { count: 1, liked: false }
      answerWith({ count: 4, liked: true })
      render('a', post)
      await act(async () => shown.toggle())
      await again(post)
      expect(shown).toMatchObject({ count: 4, liked: true })
    })

    it('is as it was once the like is refused, also when nothing showed it then', async () => {
      const post = { count: 1, liked: false }
      let fail: () => void = () => {}
      vi.mocked(setLiked).mockImplementation(() => new Promise((_, reject) => (fail = () => reject(new Error('no')))))
      render('a', post)
      act(() => shown.toggle())
      act(() => root.render(null))
      await act(async () => fail())
      render('a', post)
      expect(shown).toMatchObject({ count: 1, liked: false })
    })
  })

  describe('of a post that is read again', () => {
    it('is what the server says now', async () => {
      vi.mocked(setLiked).mockResolvedValue({ count: 2, liked: true })
      render('a', { count: 1, liked: false })
      await act(async () => shown.toggle())
      // Taken back on another device since, and others liked it.
      render('a', { count: 7, liked: false })
      expect(shown).toMatchObject({ count: 7, liked: false })
    })

    it('keeps what was just asked for until the server has answered that', async () => {
      let settle: () => void = () => {}
      vi.mocked(setLiked).mockImplementation(() => new Promise((resolve) => (settle = () => resolve({ count: 8, liked: true }))))
      render('a', { count: 1, liked: false })
      act(() => shown.toggle())
      render('a', { count: 7, liked: false })
      expect(shown).toMatchObject({ count: 2, liked: true })
      await act(async () => settle())
      expect(shown).toMatchObject({ count: 8, liked: true })
    })

    it('is that on every page that shows it', () => {
      const pages: Record<string, Shown> = {}
      function Page({ name, initial }: { name: string; initial: Likes }) {
        pages[name] = useLike('a', initial)
        return null
      }
      const feed = createElement(Page, { key: 'feed', name: 'feed', initial: { count: 1, liked: false } })
      act(() => root.render([feed]))
      act(() => root.render([feed, createElement(Page, { key: 'post', name: 'post', initial: { count: 5, liked: false } })]))
      expect(pages.post).toMatchObject({ count: 5, liked: false })
      expect(pages.feed).toMatchObject({ count: 5, liked: false })
    })
  })
})
