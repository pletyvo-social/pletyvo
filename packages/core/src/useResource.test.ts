import { ApiError } from '@pletyvo/api-client/api'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from './test/askedServer'
import { type Loaded, useResource } from './useResource'

type Thing = { name: string }

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const offline = new ApiError(0, 'NETWORK_ERROR', 'No connection')

describe('useResource', () => {
  let root: Root
  let resource: ReturnType<typeof useResource<Thing>>
  /** What each render showed, and for which path. */
  let shown: { path: string; loaded: Loaded<Thing> }[]

  function Probe({ path }: { path: string }) {
    resource = useResource<Thing>(path)
    shown.push({ path, loaded: resource.loaded })
    return null
  }

  const open = (path: string) => act(() => root.render(createElement(Probe, { path })))
  const leave = () => act(() => root.render(null))
  const ready = (name: string) => ({ status: 'ready', data: { name } })

  beforeEach(() => {
    server = askedServer()
    shown = []
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => act(() => root.unmount()))

  it('reads once when it opens', async () => {
    open('/a')
    expect(resource.loaded).toEqual({ status: 'loading' })
    await server.answer('/a', { name: 'a' })
    expect(resource.loaded).toEqual(ready('a'))
    expect(server.asked).toEqual(['GET /a'])
  })

  it('reads again when it opens again, from "loading"', async () => {
    open('/a')
    await server.answer('/a', { name: 'a' })
    leave()
    shown = []
    open('/a')
    expect(shown.map(({ loaded }) => loaded.status)).not.toContain('ready')
    await server.answer('/a', { name: 'a2' })
    expect(resource.loaded).toEqual(ready('a2'))
    expect(server.asked).toEqual(['GET /a', 'GET /a'])
  })

  it('shows "loading" at once for another path, and drops the older answer', async () => {
    open('/a')
    open('/b')
    await server.answer('/a', { name: 'a' })
    expect(resource.loaded).toEqual({ status: 'loading' })
    await server.answer('/b', { name: 'b' })
    expect(resource.loaded).toEqual(ready('b'))

    open('/a')
    await server.answer('/a', { name: 'a2' })
    // No render of one path ever had the other's data.
    for (const { path, loaded } of shown) if (loaded.status === 'ready') expect(loaded.data.name[0]).toBe(path[1])
    expect(server.asked).toEqual(['GET /a', 'GET /b', 'GET /a'])
  })

  it('goes on from what it showed when it comes back before the other path answered, and reads it again', async () => {
    open('/a')
    await server.answer('/a', { name: 'a' })
    act(() => resource.update((thing) => ({ name: `${thing.name}!` })))
    open('/b')
    expect(resource.loaded).toEqual({ status: 'loading' })
    open('/a')
    expect(resource.loaded).toEqual(ready('a!'))
    expect(server.asked).toEqual(['GET /a', 'GET /b', 'GET /a'])
    await server.answer('/a', { name: 'a2' })
    expect(resource.loaded).toEqual(ready('a2'))
  })

  it('says "loading" when it comes back after the other path answered', async () => {
    open('/a')
    await server.answer('/a', { name: 'a' })
    open('/b')
    await server.answer('/b', { name: 'b' })
    open('/a')
    expect(resource.loaded).toEqual({ status: 'loading' })
  })

  it('keeps what it shows when an older path’s answer comes last', async () => {
    open('/a')
    open('/b')
    await server.answer('/b', { name: 'b' })
    await server.answer('/a', { name: 'a' })
    expect(resource.loaded).toEqual(ready('b'))
  })

  it('goes back to "loading" on retry(), and asks once', async () => {
    open('/a')
    await server.fail('/a', offline)
    expect(resource.loaded).toEqual({ status: 'failed', error: offline })
    act(() => resource.retry())
    expect(resource.loaded).toEqual({ status: 'loading' })
    await server.answer('/a', { name: 'a' })
    expect(resource.loaded).toEqual(ready('a'))
    act(() => resource.retry())
    expect(resource.loaded).toEqual({ status: 'loading' })
    expect(server.asked).toEqual(['GET /a', 'GET /a', 'GET /a'])
  })

  it('shows only the newer answer when retried while it loads', async () => {
    open('/a')
    act(() => resource.retry())
    await server.answer('/a', { name: 'older' })
    expect(resource.loaded).toEqual({ status: 'loading' })
    await server.answer('/a', { name: 'newer' })
    expect(resource.loaded).toEqual(ready('newer'))
    expect(server.asked).toEqual(['GET /a', 'GET /a'])
  })

  it('changes a loaded copy with update(), and nothing before that', async () => {
    const rename = (thing: Thing) => ({ name: `${thing.name}!` })
    open('/a')
    act(() => resource.update(rename))
    expect(resource.loaded).toEqual({ status: 'loading' })
    await server.answer('/a', { name: 'a' })
    expect(resource.loaded).toEqual(ready('a'))
    act(() => resource.update(rename))
    act(() => resource.update(rename))
    expect(resource.loaded).toEqual(ready('a!!'))
    expect(server.asked).toEqual(['GET /a'])
  })

  it('keeps the copy on refresh() while it reads, and when it fails', async () => {
    open('/a')
    await server.answer('/a', { name: 'a' })
    shown = []

    let done = false
    act(() => void resource.refresh().then(() => (done = true)))
    expect(resource.loaded).toEqual(ready('a'))
    await server.fail('/a', offline)
    expect(done).toBe(true)
    expect(resource.loaded).toEqual(ready('a'))

    act(() => void resource.refresh())
    await server.answer('/a', { name: 'a2' })
    expect(resource.loaded).toEqual(ready('a2'))
    expect(shown.map(({ loaded }) => loaded.status)).not.toContain('loading')
    expect(server.asked).toEqual(['GET /a', 'GET /a', 'GET /a'])
  })

  it('drops the answer to a refresh() of the path before', async () => {
    open('/a')
    await server.answer('/a', { name: 'a' })
    act(() => void resource.refresh())
    open('/b')
    await server.answer('/a', { name: 'a2' })
    expect(resource.loaded).toEqual({ status: 'loading' })
    await server.answer('/b', { name: 'b' })
    expect(resource.loaded).toEqual(ready('b'))

    act(() => void resource.refresh())
    open('/c')
    await server.answer('/c', { name: 'c' })
    await server.answer('/b', { name: 'b2' })
    expect(resource.loaded).toEqual(ready('c'))
  })

  it('asks and fails at once when the device is offline', async () => {
    window.dispatchEvent(new Event('offline'))
    try {
      open('/a')
      expect(server.asked).toEqual(['GET /a'])
      await server.fail('/a', offline)
      expect(resource.loaded).toEqual({ status: 'failed', error: offline })
    } finally {
      // Back online, nothing is read again by itself.
      await act(async () => window.dispatchEvent(new Event('online')))
    }
    expect(server.asked).toEqual(['GET /a'])
  })

  it('reads nothing again when the tab is shown again', async () => {
    open('/a')
    await server.answer('/a', { name: 'a' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })
    expect(server.asked).toEqual(['GET /a'])
  })

  it('says why when someone asks to read it again and nothing answers; the copy stays', async () => {
    open('/a')
    await server.answer('/a', { name: 'a' })
    let outcome: unknown
    act(() => void resource.refreshOrThrow().catch((error: unknown) => (outcome = error)))
    await server.fail('/a', offline)
    expect(outcome).toBe(offline)
    expect(resource.loaded).toEqual(ready('a'))
  })
})
