import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from './test/askedServer'
import { usePaged, type Paged } from './usePaged'

type Item = { id: string; liked?: boolean }

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const page = (ids: string[], nextCursor: string | null = null) => ({ items: ids.map((id) => ({ id })), nextCursor })

describe('usePaged', () => {
  let root: Root
  let list: Paged<Item>

  function Probe({ path }: { path: string | null }) {
    list = usePaged<Item>(path, 2, (item) => item.id)
    return null
  }

  const show = (path: string | null) => act(() => root.render(createElement(Probe, { path })))
  const shown = () => list.items.map((item) => item.id)

  beforeEach(() => {
    server = askedServer()
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => act(() => root.unmount()))

  it('keeps the last list, marked stale, while the next path loads', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2']))
    show('/b')
    expect(list).toMatchObject({ status: 'ready', stale: true })
    expect(shown()).toEqual(['1', '2'])
    await server.answer('/b?limit=2', page(['3']))
    expect(list).toMatchObject({ status: 'ready', stale: false })
    expect(shown()).toEqual(['3'])
    expect(server.asked).toEqual(['GET /a?limit=2', 'GET /b?limit=2'])
  })

  it('changes nothing in a stale list, and asks for no more of it', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
    show('/b')
    act(() => list.loadMore())
    act(() => list.update(() => true, (item) => ({ ...item, liked: true })))
    act(() => list.remove((item) => item.id === '1'))
    expect(list.items).toEqual([{ id: '1' }, { id: '2' }])
    expect(server.asked).toEqual(['GET /a?limit=2', 'GET /b?limit=2'])
  })

  it('doesn’t bring back the list before a failed one for the next path', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2']))
    show('/b')
    const lost = new Error('lost')
    await server.fail('/b?limit=2', lost)
    expect(list).toMatchObject({ status: 'failed', error: lost, items: [], stale: false })
    // The list before the failed one doesn't come back.
    show('/c')
    expect(list).toMatchObject({ status: 'loading', items: [], stale: false })
  })

  it('reads nothing without a path, and keeps the last list, stale', async () => {
    show(null)
    expect(list).toMatchObject({ status: 'loading', items: [], stale: false })
    expect(server.asked).toEqual([])
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2']))
    show(null)
    expect(list).toMatchObject({ status: 'ready', stale: true })
    expect(shown()).toEqual(['1', '2'])
    expect(server.asked).toEqual(['GET /a?limit=2'])
  })

  it('adds the page size to the query a path has', async () => {
    show('/a?q=one')
    await server.answer('/a?q=one&limit=2', page(['1', '2'], 'c2'))
    act(() => list.loadMore())
    expect(server.asked).toEqual(['GET /a?q=one&limit=2', 'GET /a?q=one&limit=2&cursor=c2'])
  })

  it('drops a page of an earlier read of the same path', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
    act(() => list.loadMore())
    // Another search, then the first one again, before that page came back.
    show('/b')
    await server.answer('/b?limit=2', page([]))
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
    // The old page 2 comes back last; the new read hasn't asked for it.
    await server.answer('/a?limit=2&cursor=c2', page(['3', '4']))
    expect(shown()).toEqual(['1', '2'])
    expect(list.more).toBe('idle')
  })

  it('asks for the next page once however often loadMore() is called, and shows no item twice', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
    act(() => list.loadMore())
    expect(list.more).toBe('loading')
    act(() => list.loadMore())
    act(() => list.loadMore())
    await server.answer('/a?limit=2&cursor=c2', page(['2', '3']))
    expect(shown()).toEqual(['1', '2', '3'])
    expect(list.more).toBe('done')
    act(() => list.loadMore())
    expect(server.asked).toEqual(['GET /a?limit=2', 'GET /a?limit=2&cursor=c2'])
  })

  it('keeps an item changed or removed while the next page loads as it is', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
    act(() => list.loadMore())
    act(() => list.update((item) => item.id === '1', (item) => ({ ...item, liked: true })))
    act(() => list.remove((item) => item.id === '2'))
    await server.answer('/a?limit=2&cursor=c2', page(['3', '4'], 'c4'))
    expect(list.items).toEqual([{ id: '1', liked: true }, { id: '3' }, { id: '4' }])
    expect(list.more).toBe('idle')
  })

  it('lets a failed next page be asked for again', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
    act(() => list.loadMore())
    await server.fail('/a?limit=2&cursor=c2', new Error('lost'))
    expect(list).toMatchObject({ status: 'ready', more: 'failed' })
    expect(shown()).toEqual(['1', '2'])
    act(() => list.loadMore())
    expect(list.more).toBe('loading')
    await server.answer('/a?limit=2&cursor=c2', page(['3']))
    expect(shown()).toEqual(['1', '2', '3'])
  })

  it('keeps the list, stale, while retry() reads it again', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
    act(() => list.retry())
    expect(list).toMatchObject({ status: 'ready', stale: true })
    await server.answer('/a?limit=2', page(['1'], null))
    expect(list).toMatchObject({ status: 'ready', stale: false, more: 'done' })
    expect(shown()).toEqual(['1'])
    expect(server.asked).toEqual(['GET /a?limit=2', 'GET /a?limit=2'])
  })

  it('removes an item in place, keeping the pages loaded', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
    act(() => list.loadMore())
    await server.answer('/a?limit=2&cursor=c2', page(['3', '4'], 'c4'))
    act(() => list.remove((item) => item.id === '3'))
    expect(shown()).toEqual(['1', '2', '4'])
    expect(list).toMatchObject({ status: 'ready', stale: false, more: 'idle' })
    // The next page still follows the last one loaded.
    act(() => list.loadMore())
    expect(server.asked).toEqual(['GET /a?limit=2', 'GET /a?limit=2&cursor=c2', 'GET /a?limit=2&cursor=c4'])
  })

  it('asks for nothing when removing empties a list that was all there', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2']))
    act(() => list.remove(() => true))
    expect(list).toMatchObject({ status: 'ready', items: [], stale: false, more: 'done' })
    expect(server.asked).toEqual(['GET /a?limit=2'])
  })

  it('reads the list again when removing empties it but the server has more', async () => {
    show('/a')
    await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
    act(() => list.remove(() => true))
    // Nothing deleted lingers while the rest loads.
    expect(list.items).toEqual([])
    await server.answer('/a?limit=2', page(['3']))
    expect(shown()).toEqual(['3'])
    expect(list).toMatchObject({ status: 'ready', stale: false, more: 'done' })
    expect(server.asked).toEqual(['GET /a?limit=2', 'GET /a?limit=2'])
  })

  describe('refreshOrThrow()', () => {
    it('puts the first page as it is now in place of what was read', async () => {
      show('/a')
      await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
      act(() => list.loadMore())
      await server.answer('/a?limit=2&cursor=c2', page(['3']))
      act(() => void list.refreshOrThrow())
      expect(shown()).toEqual(['1', '2', '3'])
      await server.answer('/a?limit=2', page(['0', '1'], 'c1'))
      expect(shown()).toEqual(['0', '1'])
      act(() => list.loadMore())
      expect(server.asked.at(-1)).toBe('GET /a?limit=2&cursor=c1')
    })

    it('says why when nothing answers, and the list stays', async () => {
      show('/a')
      await server.answer('/a?limit=2', page(['1', '2'], 'c2'))
      let outcome: unknown
      act(() => void list.refreshOrThrow().catch((error: unknown) => (outcome = error)))
      const lost = new Error('lost')
      await server.fail('/a?limit=2', lost)
      expect(outcome).toBe(lost)
      expect(shown()).toEqual(['1', '2'])
    })
  })
})
