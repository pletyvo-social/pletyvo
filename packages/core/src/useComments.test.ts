import type { Comment } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from './test/askedServer'
import { type CommentList, useComments } from './useComments'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const comment = (n: number, over: Partial<Comment> = {}) =>
  ({ id: `c${n}`, likes: { count: 0, liked: false }, replyTo: null, ...over }) as Comment
/** A page as the server has it: the newest first. */
const page = (ns: number[], nextCursor: string | null = null) => ({ items: ns.map((n) => comment(n)), nextCursor })

describe('useComments, read again', () => {
  let root: Root
  let comments: CommentList

  function Place() {
    comments = useComments('p')
    return null
  }
  const shown = () => comments.items.map(({ id }) => id).join(' ')
  /** Someone asks for it, and is told how it went. */
  const ask = (outcome: { is?: unknown } = {}) =>
    act(() => void comments.refreshOrThrow().then(() => (outcome.is = 'read'), (error: unknown) => (outcome.is = error)))

  beforeEach(async () => {
    server = askedServer()
    root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Place)))
    await server.answer('/posts/p/comments?limit=3', page([5, 4, 3], 'c3'))
  })
  afterEach(() => act(() => root.unmount()))

  it('shows what came since, beside those it showed; earlier ones stay behind their button', async () => {
    ask()
    expect(shown()).toBe('c3 c4 c5')
    await server.answer('/posts/p/comments?limit=23', page([7, 6, 5, 4, 3, 2, 1]))
    expect(shown()).toBe('c3 c4 c5 c6 c7')
    expect(comments.earlier).toBe('idle')
    act(() => comments.loadEarlier())
    await server.answer('/posts/p/comments?limit=20&cursor=c3', page([2, 1]))
    expect(shown()).toBe('c1 c2 c3 c4 c5 c6 c7')
    expect(comments.earlier).toBe('done')
  })

  it('shows them as the server has them, and none that is gone there', async () => {
    act(() => comments.add(comment(6)))
    act(() => comments.add(comment(7)))
    ask()
    // Sent while that is on its way.
    act(() => comments.add(comment(8)))
    await server.answer('/posts/p/comments?limit=25', {
      items: [comment(7, { likes: { count: 2, liked: false } }), comment(5), comment(4), comment(2)],
      nextCursor: 'c2',
    })
    expect(shown()).toBe('c4 c5 c7 c8')
    expect(comments.items.find(({ id }) => id === 'c7')?.likes.count).toBe(2)
    expect(comments.earlier).toBe('idle')
  })

  it('keeps those further back than the server gives at a time', async () => {
    act(() => comments.loadEarlier())
    const earlier = Array.from({ length: 60 }, (_, n) => 299 - n)
    await server.answer('/posts/p/comments?limit=20&cursor=c3', page(earlier, 'c240'))
    ask()
    await server.answer('/posts/p/comments?limit=50', page([6, 5, 4, 3, ...earlier.slice(0, 46)], 'c254'))
    expect(comments.items.map(({ id }) => id)).toEqual([...earlier.toReversed(), 3, 4, 5, 6].map((n) => `c${n}`))
    act(() => comments.loadEarlier())
    expect(comments.earlier).toBe('loading')
    await server.answer('/posts/p/comments?limit=20&cursor=c240', page([239]))
    expect(comments.earlier).toBe('done')
  })

  it.each([
    ['more came than the server gives at a time', page([96, 95, 94, 93, 92], 'c92'), 'c94 c95 c96'],
    ['all that it showed are gone', page([26, 25, 24, 23, 22]), 'c24 c25 c26'],
  ])('shows the latest few, as when it opens, where %s', async (_, answer, few) => {
    ask()
    await server.answer('/posts/p/comments?limit=23', answer)
    expect(shown()).toBe(few)
    expect(comments.earlier).toBe('idle')
    act(() => comments.loadEarlier())
    expect(server.asked.at(-1)).toBe(`GET /posts/p/comments?limit=20&cursor=${few.split(' ')[0]}`)
  })

  it('has no earlier ones where the server has none', async () => {
    ask()
    await server.answer('/posts/p/comments?limit=23', page([5, 4, 3]))
    expect(comments.earlier).toBe('done')
  })

  it('begins to read where nothing could be read', async () => {
    await act(async () => root.render(null))
    await act(async () => root.render(createElement(Place)))
    await server.fail('/posts/p/comments?limit=3', new Error('lost'))
    expect(comments.status).toBe('failed')
    ask()
    expect(comments.status).toBe('loading')
    await server.answer('/posts/p/comments?limit=3', page([5]))
    expect(shown()).toBe('c5')
  })

  it('says when nothing answers, and what is shown stays', async () => {
    const outcome: { is?: unknown } = {}
    act(() => comments.add(comment(6)))
    ask(outcome)
    const lost = new Error('lost')
    await server.fail('/posts/p/comments?limit=24', lost)
    expect(outcome.is).toBe(lost)
    expect(shown()).toBe('c3 c4 c5 c6')
  })
})
