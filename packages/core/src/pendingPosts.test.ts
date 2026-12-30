import { api } from '@pletyvo/api-client/api'
import { clearSession } from '@pletyvo/api-client/session'
import type { PendingPost } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelPendingPost, pendingPostAdded, refreshPendingPosts, usePendingPosts } from './pendingPosts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@pletyvo/api-client/api', () => ({ api: vi.fn() }))

const post = (id: string, wall: string) => ({ id, wall }) as PendingPost

describe('usePendingPosts', () => {
  let root: Root
  const onGone = vi.fn()
  let shown: string[] = []
  const answer = (...items: PendingPost[]) => vi.mocked(api).mockResolvedValue({ items })

  const asks = () => vi.mocked(api).mock.calls.length
  const later = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))

  beforeEach(() => {
    clearSession()
    vi.useFakeTimers()
    vi.mocked(api).mockReset()
    onGone.mockReset()
    root = createRoot(document.createElement('div'))
  })
  afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
  })

  function Wall() {
    shown = usePendingPosts(['Olena'], onGone).map((p) => p.id)
    return null
  }

  it('shows a wall’s until they are published, and asks no more then', async () => {
    answer()
    await act(async () => root.render(createElement(Wall)))
    expect(shown).toEqual([])

    answer(post('1', 'olena'), post('2', 'film_club'))
    await act(async () => pendingPostAdded(post('1', 'olena')))
    expect(shown).toEqual(['1'])

    // The other wall's goes: nothing for this one.
    answer(post('1', 'olena'))
    await act(async () => vi.advanceTimersByTimeAsync(1500))
    expect(onGone).not.toHaveBeenCalled()

    answer()
    await act(async () => vi.advanceTimersByTimeAsync(1500))
    expect(shown).toEqual([])
    expect(onGone).toHaveBeenCalledTimes(1)
    const asked = vi.mocked(api).mock.calls.length
    await act(async () => vi.advanceTimersByTimeAsync(20_000))
    expect(vi.mocked(api).mock.calls).toHaveLength(asked)
  })

  it('asks less often after a while, and one question at a time however many were asked for', async () => {
    answer(post('1', 'olena'))
    await act(async () => root.render(createElement(Wall)))
    await act(async () => {
      void refreshPendingPosts()
      void refreshPendingPosts()
    })
    const before = asks()
    await later(1500)
    expect(asks()).toBe(before + 1)
    // Ten reads at 1.5 s, then every 5 s.
    await later(6 * 1500)
    const settled = asks()
    await later(20_000)
    expect(asks() - settled).toBeLessThanOrEqual(5)
    expect(asks() - settled).toBeGreaterThanOrEqual(3)
  })

  it('asks nothing while no place shows them', async () => {
    answer(post('1', 'olena'))
    await act(async () => root.render(createElement(Wall)))
    act(() => root.render(null))
    const before = asks()
    await later(20_000)
    expect(asks()).toBe(before)

    // One sent from a page without the list: read once, for the next place.
    await act(async () => pendingPostAdded(post('2', 'olena')))
    await later(20_000)
    expect(asks()).toBe(before + 1)
  })

  it('shows one just sent at once, and waits for a slow answer before asking again', async () => {
    let arrive!: (page: { items: PendingPost[] }) => void
    vi.mocked(api).mockImplementation(() => new Promise((resolve) => (arrive = resolve)))
    await act(async () => root.render(createElement(Wall)))
    await act(async () => pendingPostAdded(post('1', 'olena')))
    await act(async () => pendingPostAdded(post('1', 'olena')))
    expect(shown).toEqual(['1'])
    expect(asks()).toBe(3)
    await later(20_000)
    expect(asks()).toBe(3)

    await act(async () => arrive({ items: [post('1', 'olena')] }))
    await later(1500)
    expect(asks()).toBe(4)
  })

  it('asks often again once another is sent', async () => {
    answer(post('1', 'olena'))
    await act(async () => root.render(createElement(Wall)))
    await later(20 * 1500)
    answer(post('2', 'olena'), post('1', 'olena'))
    await act(async () => pendingPostAdded(post('2', 'olena')))
    const before = asks()
    await later(1500)
    expect(asks()).toBe(before + 1)
  })

  it('keeps those shown when a read fails, and goes on asking', async () => {
    answer(post('1', 'olena'))
    await act(async () => root.render(createElement(Wall)))
    vi.mocked(api).mockRejectedValueOnce(new Error('offline'))
    await later(1500)
    expect(shown).toEqual(['1'])
    const before = asks()
    await later(1500)
    expect(asks()).toBe(before + 1)
  })

  it('reads them again after one is taken back', async () => {
    answer(post('1', 'olena'), post('2', 'olena'))
    await act(async () => root.render(createElement(Wall)))
    answer(post('2', 'olena'))
    await act(async () => cancelPendingPost('1'))
    expect(api).toHaveBeenCalledWith('/pending-posts/1', { method: 'DELETE' })
    expect(shown).toEqual(['2'])
  })

  it('shows none after a sign-out, and asks no more', async () => {
    answer(post('1', 'olena'))
    await act(async () => root.render(createElement(Wall)))
    act(() => clearSession())
    expect(shown).toEqual([])
    const before = asks()
    await later(20_000)
    expect(asks()).toBe(before)
  })
})
