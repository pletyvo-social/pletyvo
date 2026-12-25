import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { type PendingPost, pendingPostAdded, usePendingPosts } from './pendingPosts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('./api', () => ({ api: vi.fn() }))

const post = (id: string, wall: string) => ({ id, wall }) as PendingPost

describe('usePendingPosts', () => {
  let root: Root
  const onGone = vi.fn()
  let shown: string[] = []
  const answer = (...items: PendingPost[]) => vi.mocked(api).mockResolvedValue({ items })

  beforeEach(() => {
    vi.useFakeTimers()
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
})
