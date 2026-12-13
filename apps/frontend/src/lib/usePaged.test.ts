import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePaged, type Paged } from './usePaged'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Item = { id: string }
type Pending = { path: string; resolve: (page: unknown) => void }

/** Requests the hook made, answered when a test says so. */
const pending: Pending[] = []

vi.mock('./api', () => ({
  api: vi.fn((path: string) => new Promise((resolve) => pending.push({ path, resolve }))),
}))

const page = (ids: string[], nextCursor: string | null = null) => ({ items: ids.map((id) => ({ id })), nextCursor })

/** Answers the oldest request for exactly `path`. */
async function answer(path: string, body: unknown) {
  const index = pending.findIndex((request) => request.path === path)
  expect(index).toBeGreaterThan(-1)
  const [request] = pending.splice(index, 1)
  await act(async () => request.resolve(body))
}

describe('usePaged', () => {
  let root: Root
  let list: Paged<Item>

  function Probe({ path }: { path: string }) {
    list = usePaged<Item>(path, 2, (item) => item.id)
    return null
  }

  const show = (path: string) => act(() => root.render(createElement(Probe, { path })))

  beforeEach(() => {
    pending.length = 0
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => act(() => root.unmount()))

  it('keeps the last list, marked stale, while the next path loads', async () => {
    await show('/a')
    await answer('/a?limit=2', page(['1', '2']))
    await show('/b')
    expect(list).toMatchObject({ status: 'ready', stale: true })
    expect(list.items.map((item) => item.id)).toEqual(['1', '2'])
    await answer('/b?limit=2', page(['3']))
    expect(list).toMatchObject({ status: 'ready', stale: false })
    expect(list.items.map((item) => item.id)).toEqual(['3'])
  })

  it('drops a page of an earlier read of the same path', async () => {
    await show('/a')
    await answer('/a?limit=2', page(['1', '2'], 'c2'))
    act(() => list.loadMore())
    // Another search, then the first one again, before that page came back.
    await show('/b')
    await answer('/b?limit=2', page([]))
    await show('/a')
    await answer('/a?limit=2', page(['1', '2'], 'c2'))
    // The old page 2 comes back last; the new read hasn't asked for it.
    await answer('/a?limit=2&cursor=c2', page(['3', '4']))
    expect(list.items.map((item) => item.id)).toEqual(['1', '2'])
    expect(list.more).toBe('idle')
  })

  it('removes an item in place, keeping the pages loaded', async () => {
    await show('/a')
    await answer('/a?limit=2', page(['1', '2'], 'c2'))
    act(() => list.loadMore())
    await answer('/a?limit=2&cursor=c2', page(['3', '4'], 'c4'))
    act(() => list.remove((item) => item.id === '3'))
    expect(list.items.map((item) => item.id)).toEqual(['1', '2', '4'])
    expect(list).toMatchObject({ status: 'ready', stale: false, more: 'idle' })
    expect(pending).toEqual([])
    // The next page still follows the last one loaded.
    act(() => list.loadMore())
    expect(pending.map((request) => request.path)).toEqual(['/a?limit=2&cursor=c4'])
  })

  it('reads the list again when removing empties it but the server has more', async () => {
    await show('/a')
    await answer('/a?limit=2', page(['1', '2'], 'c2'))
    act(() => list.remove(() => true))
    // Nothing deleted lingers while the rest loads.
    expect(list.items).toEqual([])
    await answer('/a?limit=2', page(['3']))
    expect(list.items.map((item) => item.id)).toEqual(['3'])
    expect(list).toMatchObject({ status: 'ready', stale: false, more: 'done' })
  })
})
