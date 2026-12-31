import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import type { ReactionCount } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyReaction } from './reactions'
import { useReactions } from './useReactions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
  container = document.createElement('div')
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  clearSession()
  vi.unstubAllGlobals()
})

/** The server answers each request with `answer`, or fails it. */
function server(answer: (init: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => answer(init))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
const items = (list: ReactionCount[]) => new Response(JSON.stringify({ items: list }))

describe('applyReaction', () => {
  const two: ReactionCount[] = [
    { emoji: '👍', count: 2, mine: false },
    { emoji: '❤️', count: 1, mine: true },
  ]

  it('adds one to the emoji picked, and takes it from the one replaced', () => {
    expect(applyReaction(two, '👍')).toEqual([{ emoji: '👍', count: 3, mine: true }])
    expect(applyReaction([], '🔥')).toEqual([{ emoji: '🔥', count: 1, mine: true }])
  })

  it('takes the reaction back, and keeps the others', () => {
    expect(applyReaction(two, null)).toEqual([{ emoji: '👍', count: 2, mine: false }])
  })
})

describe('useReactions', () => {
  let state: ReturnType<typeof useReactions>

  function Probe({ initial }: { initial: ReactionCount[] }) {
    state = useReactions('c1', initial)
    return null
  }

  it('shows a reaction at once, then what the server says', async () => {
    let release: () => void = () => {}
    const fetch = server(
      () =>
        new Promise((resolve) => {
          release = () => resolve(items([{ emoji: '😂', count: 2, mine: true }]))
        }),
    )
    act(() => root.render(createElement(Probe, { initial: [{ emoji: '😂', count: 1, mine: false }] })))

    act(() => state.set('😂'))
    expect(state.items).toEqual([{ emoji: '😂', count: 2, mine: true }])
    expect(state.mine).toBe('😂')
    expect(fetch).toHaveBeenCalledWith('/api/v1/posts/c1/reaction', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ emoji: '😂' }) }))
    await act(async () => release())
    expect(state.items).toEqual([{ emoji: '😂', count: 2, mine: true }])
  })

  it('takes the reaction back when the same emoji is picked again', async () => {
    const fetch = server(() => items([]))
    act(() => root.render(createElement(Probe, { initial: [{ emoji: '🔥', count: 1, mine: true }] })))

    await act(async () => state.set('🔥'))
    expect(state.items).toEqual([])
    expect(state.mine).toBeNull()
    expect(fetch.mock.calls[0][1].method).toBe('DELETE')
  })

  it('keeps the counts it knew when the answer lacks other servers’ people', async () => {
    server(() => new Response(JSON.stringify({ items: [{ emoji: '👍', count: 1, mine: true }], partial: true })))
    const initial = [
      { emoji: '🔥', count: 2, mine: false },
      { emoji: '👍', count: 1, mine: false },
    ]
    act(() => root.render(createElement(Probe, { initial })))
    await act(async () => state.set('👍'))
    expect(state.items).toEqual([
      { emoji: '🔥', count: 2, mine: false },
      { emoji: '👍', count: 2, mine: true },
    ])
    expect(state.failed).toBe(false)
  })

  it('goes back and says so when the server refuses', async () => {
    server(() => new Response(JSON.stringify({ statusCode: 500, errorCode: 'X', message: 'no' }), { status: 500 }))
    const initial = [{ emoji: '👍', count: 1, mine: true }]
    act(() => root.render(createElement(Probe, { initial })))

    await act(async () => state.set('😮'))
    expect(state.items).toEqual(initial)
    expect(state.failed).toBe(true)
  })

  it('sends one change at a time, so a pick taken back at once leaves none', async () => {
    const sent: string[] = []
    const answers: (() => void)[] = []
    server(
      (init) =>
        new Promise((resolve) => {
          sent.push(init.method!)
          answers.push(() => resolve(items(init.method === 'PUT' ? [{ emoji: '🔥', count: 1, mine: true }] : [])))
        }),
    )
    act(() => root.render(createElement(Probe, { initial: [] })))
    act(() => state.set('🔥'))
    act(() => state.set('🔥'))
    expect(state.items).toEqual([])
    // The DELETE waits for the PUT's answer: it can't pass it on the way.
    expect(sent).toEqual(['PUT'])
    await act(async () => answers[0]())
    await vi.waitFor(() => expect(sent).toEqual(['PUT', 'DELETE']))
    expect(state.items).toEqual([])
    await act(async () => answers[1]())
    expect(state.items).toEqual([])
    expect(state.mine).toBeNull()
  })

  it('goes back to what the server last took, not to a pick it never took', async () => {
    const confirmed = [{ emoji: '👍', count: 1, mine: true }]
    let calls = 0
    server(() => {
      calls += 1
      return new Response(JSON.stringify({ statusCode: 500, errorCode: 'X', message: 'no' }), { status: 500 })
    })
    act(() => root.render(createElement(Probe, { initial: confirmed })))
    act(() => state.set('😮'))
    act(() => state.set('🔥'))
    expect(state.mine).toBe('🔥')
    await vi.waitFor(() => expect(state.failed).toBe(true))
    expect(state.items).toEqual(confirmed)
    expect(calls).toBe(1)
  })

  it('goes on from what became of them when a list draws the comment again', async () => {
    server(() => items([{ emoji: '🔥', count: 3, mine: true }]))
    const initial: ReactionCount[] = [{ emoji: '🔥', count: 1, mine: false }]
    act(() => root.render(createElement(Probe, { initial })))
    await act(async () => state.set('🔥'))
    act(() => root.render(null))
    act(() => root.render(createElement(Probe, { initial })))
    expect(state.items).toEqual([{ emoji: '🔥', count: 3, mine: true }])
  })

  it('are what the server says once the comment is read again', () => {
    act(() => root.render(createElement(Probe, { initial: [] })))
    act(() => root.render(createElement(Probe, { initial: [{ emoji: '😂', count: 2, mine: false }] })))
    expect(state.items).toEqual([{ emoji: '😂', count: 2, mine: false }])
  })
})
