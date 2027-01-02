import { ApiError } from '@pletyvo/api-client/api'
import type { Pack, Sticker } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from './test/askedServer'
import { usePack } from './usePack'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const lost = new ApiError(0, 'NETWORK_ERROR', 'No connection')
const sticker = (id: string) => ({ id, packId: 'p1', url: '', smallUrl: '', caption: id }) satisfies Sticker
const PACK = { id: 'p1', name: 'Forest', inCollection: false, stickers: [sticker('s1'), sticker('s2')] } as Pack

let root: Root
let pack: ReturnType<typeof usePack>
const changed = vi.fn()
const open = (path: string, selected?: string) => act(() => root.render(createElement(() => ((pack = usePack(path, { selected, changed })), null))))
const shown = () => (pack.loaded.status === 'ready' ? pack.loaded.data : undefined)

beforeEach(() => {
  changed.mockReset()
  server = askedServer()
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(() => root.unmount()))

it('opens at the sticker it was opened from, and at another one picked in it', async () => {
  open('/stickers/s2', 's2')
  expect(pack.chosen).toBeUndefined()
  await server.answer('/stickers/s2', PACK)
  expect(pack.chosen?.caption).toBe('s2')
  act(() => pack.choose('s1'))
  expect(pack.chosen?.caption).toBe('s1')
})

it('says whether the pack was collected', async () => {
  open('/sticker-packs/p1')
  await server.answer('/sticker-packs/p1', PACK)
  const said: boolean[] = []
  const collect = () => act(async () => void pack.collect().then((done) => said.push(done)))
  await collect()
  await server.fail('PUT /sticker-packs/p1/collection', lost)
  await collect()
  await server.answer('PUT /sticker-packs/p1/collection', undefined)
  expect(said).toEqual([false, true])
})

it('adds the pack to the collection, takes it out again, and tells whoever lists it', async () => {
  open('/sticker-packs/p1')
  await server.answer('/sticker-packs/p1', PACK)
  await act(async () => void pack.collect())
  expect(pack.busy).toBe(true)
  expect(server.asked.at(-1)).toBe('PUT /sticker-packs/p1/collection')
  await server.answer('PUT /sticker-packs/p1/collection', undefined)
  expect(shown()?.inCollection).toBe(true)
  expect(pack.busy).toBe(false)
  expect(changed).toHaveBeenCalledOnce()
  await server.answer('/sticker-packs/p1', { ...PACK, inCollection: true })
  await act(async () => void pack.collect())
  expect(server.asked.at(-1)).toBe('DELETE /sticker-packs/p1/collection')
})

it('says why the pack could not be added', async () => {
  open('/sticker-packs/p1')
  await server.answer('/sticker-packs/p1', PACK)
  await act(async () => void pack.collect())
  await server.fail('PUT /sticker-packs/p1/collection', lost)
  expect(pack.error).toBe('No connection')
  expect(shown()?.inCollection).toBe(false)
  expect(changed).not.toHaveBeenCalled()
})

it('takes down a sticker or the pack for an administrator, with the reason', async () => {
  open('/stickers/s2', 's2')
  await server.answer('/stickers/s2', PACK)
  const outcomes: boolean[] = []
  await act(async () => void pack.takeDown('sticker', 'spam').then((done) => outcomes.push(done)))
  await server.answer('DELETE /admin/stickers/s2', undefined)
  await act(async () => void pack.takeDown('pack', '').then((done) => outcomes.push(done)))
  await server.fail('DELETE /admin/sticker-packs/p1', lost)
  expect(server.asked.slice(1)).toEqual(['DELETE /admin/stickers/s2 {"reason":"spam"}', 'DELETE /admin/sticker-packs/p1 {"reason":""}'])
  expect(outcomes).toEqual([true, false])
  expect(changed).toHaveBeenCalledOnce()
  expect(pack.error).toBe('No connection')
  act(() => pack.quiet())
  expect(pack.error).toBe('')
})

it('lets an administrator take down a sticker of a pack that doesn’t open for them', async () => {
  open('/stickers/s2', 's2')
  await server.answer('/stickers/s2', { ...PACK, available: false, stickers: [] })
  expect(pack.chosen).toBeUndefined()
  expect(pack.picked).toBe('s2')
  await act(async () => void pack.takeDown('sticker', ''))
  expect(server.asked.at(-1)).toBe('DELETE /admin/stickers/s2 {"reason":""}')
})
