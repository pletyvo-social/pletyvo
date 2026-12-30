import type { Post } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from '../test/askedServer'
import { type PostStream, usePosts, withNewPost, withPinChange } from './usePosts'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const post = (id: string, pinned = false) => ({ id, pinned }) as Post
const on = (id: string, wall: string, pinned = false) => ({ id, pinned, wall: { id: wall } }) as Post

describe('withNewPost', () => {
  it('puts a new post on top', () => {
    expect(withNewPost([post('b'), post('a')], post('c')).map((p) => p.id)).toEqual(['c', 'b', 'a'])
  })

  it('keeps the pinned post above a new one, on a group’s wall', () => {
    expect(withNewPost([post('p', true), post('b')], post('c'), true).map((p) => p.id)).toEqual(['p', 'c', 'b'])
  })

  it('puts a new post above a group post pinned in its group, in the feed', () => {
    expect(withNewPost([post('p', true), post('b')], post('c')).map((p) => p.id)).toEqual(['c', 'p', 'b'])
  })

  it('puts a new pinned post on top', () => {
    expect(withNewPost([post('b')], post('c', true)).map((p) => p.id)).toEqual(['c', 'b'])
  })
})

describe('withPinChange', () => {

  it('takes the pin from the group’s other posts, and leaves other walls alone', () => {
    const shown = [on('a', 'g1', true), on('b', 'g1'), on('c', 'g2', true)]
    expect(withPinChange(shown, on('b', 'g1', true)).map((p) => [p.id, p.pinned])).toEqual([
      ['a', false],
      ['b', true],
      ['c', true],
    ])
  })

  it('unpins only the post itself', () => {
    const shown = [on('a', 'g1', true), on('c', 'g2', true)]
    expect(withPinChange(shown, on('a', 'g1', false)).map((p) => p.pinned)).toEqual([false, true])
  })
})

describe('usePosts', () => {
  let root: Root
  let stream: PostStream

  function Probe({ path, pinnedFirst }: { path: string; pinnedFirst?: boolean }) {
    stream = usePosts(path, { pinnedFirst })
    return null
  }

  const open = (path: string, pinnedFirst?: boolean) => act(() => root.render(createElement(Probe, { path, pinnedFirst })))
  const page = (ids: string[], nextCursor: string | null = null) => ({ items: ids.map((id) => post(id)), nextCursor })
  const shown = () => stream.posts.map((p) => p.id)
  /** Three pages of the feed: f, e; d, c; b, a. */
  async function threePages() {
    open('/feed')
    await server.answer('/feed?limit=20', page(['f', 'e'], 'e'))
    act(() => stream.loadMore())
    await server.answer('/feed?limit=20&cursor=e', page(['d', 'c'], 'c'))
    act(() => stream.loadMore())
    await server.answer('/feed?limit=20&cursor=c', page(['b', 'a'], 'a'))
    server.asked.length = 0
  }
  /** `refresh()`, and what it says is new once the server answered. */
  async function refreshed(settle: () => Promise<void>) {
    let fresh: Post[] | undefined
    act(() => void stream.refresh().then((posts) => (fresh = posts)))
    await settle()
    return fresh?.map((p) => p.id)
  }

  beforeEach(() => {
    server = askedServer()
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => act(() => root.unmount()))

  it('reads a page when it opens, and the next one after the last', async () => {
    open('/feed')
    expect(stream).toMatchObject({ status: 'loading', posts: [], more: 'idle' })
    await server.answer('/feed?limit=20', page(['b', 'a'], 'a'))
    expect(stream).toMatchObject({ status: 'ready', more: 'idle' })
    act(() => stream.loadMore())
    expect(stream.more).toBe('loading')
    act(() => stream.loadMore())
    // One that moved between the pages shows once.
    await server.answer('/feed?limit=20&cursor=a', page(['a', 'z']))
    expect(shown()).toEqual(['b', 'a', 'z'])
    expect(stream.more).toBe('done')
    expect(server.asked).toEqual(['GET /feed?limit=20', 'GET /feed?limit=20&cursor=a'])
  })

  it('asks for the first page only on refresh(), with three pages shown', async () => {
    await threePages()
    const fresh = await refreshed(() => server.answer('/feed?limit=20', page(['g', 'f'], 'f')))
    expect(server.asked).toEqual(['GET /feed?limit=20'])
    expect(fresh).toEqual(['g'])
    expect(shown()).toEqual(['g', 'f', 'e', 'd', 'c', 'b', 'a'])
    expect(stream).toMatchObject({ status: 'ready', more: 'idle' })
    // The next page still follows the oldest post shown.
    act(() => stream.loadMore())
    expect(server.asked).toEqual(['GET /feed?limit=20', 'GET /feed?limit=20&cursor=a'])
  })

  it('shows the posts throughout a refresh(), also one that fails', async () => {
    await threePages()
    const fresh = await refreshed(async () => {
      expect(stream.status).toBe('ready')
      await server.fail('/feed?limit=20', new Error('lost'))
    })
    expect(fresh).toEqual([])
    expect(stream.status).toBe('ready')
    expect(shown()).toEqual(['f', 'e', 'd', 'c', 'b', 'a'])
  })

  it('asks for nothing on refresh() before the posts are there', async () => {
    open('/feed')
    expect(await refreshed(async () => {})).toEqual([])
    await server.fail('/feed?limit=20', new Error('lost'))
    expect(await refreshed(async () => {})).toEqual([])
    expect(server.asked).toEqual(['GET /feed?limit=20'])
  })

  it('keeps a post added and one deleted while the next page loads so', async () => {
    open('/feed')
    await server.answer('/feed?limit=20', page(['c', 'b'], 'b'))
    act(() => stream.loadMore())
    act(() => stream.add(post('d')))
    act(() => stream.remove(post('c')))
    await server.answer('/feed?limit=20&cursor=b', page(['a']))
    expect(shown()).toEqual(['d', 'b', 'a'])
  })

  it('keeps a post added while refresh() reads', async () => {
    open('/feed')
    await server.answer('/feed?limit=20', page(['b', 'a']))
    await refreshed(async () => {
      act(() => stream.add(post('c')))
      await server.answer('/feed?limit=20', page(['b', 'a']))
    })
    expect(shown().sort()).toEqual(['a', 'b', 'c'])
  })

  it('doesn’t bring back a post deleted while refresh() reads', async () => {
    open('/feed')
    await server.answer('/feed?limit=20', page(['b', 'a']))
    const fresh = await refreshed(async () => {
      act(() => stream.remove(post('b')))
      await server.answer('/feed?limit=20', page(['c', 'b', 'a']))
    })
    expect(shown()).toEqual(['c', 'a'])
    expect(fresh).toEqual(['c'])
  })

  it('puts a new post below the pinned one on a group’s wall, and moves the pin', async () => {
    open('/walls/g1/posts', true)
    await server.answer('/walls/g1/posts?limit=20', { items: [on('a', 'g1', true), on('b', 'g1')], nextCursor: null })
    act(() => stream.add(on('c', 'g1')))
    expect(shown()).toEqual(['a', 'c', 'b'])
    act(() => stream.pinChanged(on('b', 'g1', true)))
    expect(stream.posts.map((p) => p.pinned)).toEqual([false, false, true])
  })

  it('starts over on retry()', async () => {
    open('/feed')
    const lost = new Error('lost')
    await server.fail('/feed?limit=20', lost)
    expect(stream).toMatchObject({ status: 'failed', error: lost, posts: [] })
    act(() => stream.retry())
    expect(stream).toMatchObject({ status: 'loading', posts: [] })
    await server.answer('/feed?limit=20', page(['a']))
    expect(shown()).toEqual(['a'])
    expect(server.asked).toEqual(['GET /feed?limit=20', 'GET /feed?limit=20'])
  })

  it('drops a next page asked for before retry()', async () => {
    open('/feed')
    await server.answer('/feed?limit=20', page(['c', 'b'], 'b'))
    act(() => stream.loadMore())
    act(() => stream.retry())
    await server.answer('/feed?limit=20', page(['d', 'c'], 'c'))
    await server.answer('/feed?limit=20&cursor=b', page(['a']))
    expect(shown()).toEqual(['d', 'c'])
    expect(stream.more).toBe('idle')
  })

  it('shows "loading" at once for another path', async () => {
    open('/feed')
    await server.answer('/feed?limit=20', page(['a']))
    open('/walls/me/posts')
    expect(stream).toMatchObject({ status: 'loading', posts: [] })
  })
})
