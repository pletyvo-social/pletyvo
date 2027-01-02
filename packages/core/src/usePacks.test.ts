import { ApiError } from '@pletyvo/api-client/api'
import type { Pack } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from './test/askedServer'
import { type PacksOf, usePacks } from './usePacks'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const lost = new ApiError(0, 'NETWORK_ERROR', 'No connection')
const packOf = (id: string, more: Partial<Pack> = {}) =>
  ({ id, name: id, owner: 'taras', visibility: 'public', mine: false, inCollection: true, available: true, stickers: [], ...more }) as Pack
const MINE = '/sticker-packs/mine'
const ORDER = '/sticker-packs/collection/order'
const sent = (...packIds: string[]) => `PUT ${ORDER} ${JSON.stringify({ packIds })}`

let root: Root
let packs: ReturnType<typeof usePacks>
const collected = () => packs.collection.map(({ id }) => id).join('')
const open = (of: PacksOf = {}) => act(() => root.render(createElement(() => ((packs = usePacks(of)), null))))
const move = (from: number, to: number) => act(async () => void packs.order(from, to))
const uncollect = (at: number) => act(async () => void packs.uncollect(packs.collection[at]))

beforeEach(() => {
  server = askedServer()
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(() => root.unmount()))

it.each([
  ['one’s own', {}, MINE],
  ['someone’s', { username: '@olena@b.example' }, '/profiles/%40olena%40b.example/sticker-packs'],
  ['a group’s', { group: 'choir' }, '/groups/choir/sticker-packs'],
])('reads %s packs', async (_, of, path) => {
  open(of)
  expect(server.asked).toEqual([`GET ${path}`])
  await server.answer(path, { limit: 5, packs: [packOf('a', { mine: true, inCollection: false })] })
  expect(packs.own.map(({ id }) => id)).toEqual(['a'])
  expect(packs.limit).toBe(5)
})

it('tells one’s own from those one collected', async () => {
  open()
  expect(packs.own).toEqual([])
  await server.answer(MINE, { limit: 5, packs: [packOf('m', { mine: true, inCollection: false }), packOf('a'), packOf('b')] })
  expect(packs.own.map(({ id }) => id)).toEqual(['m'])
  expect(collected()).toBe('ab')
})

describe('the collection', () => {
  beforeEach(async () => {
    open()
    await server.answer(MINE, { limit: 5, packs: [packOf('m', { mine: true, inCollection: false }), packOf('a'), packOf('b'), packOf('c')] })
    server.asked.length = 0
  })

  it('shows a new order at once and sends it', async () => {
    await move(0, 2)
    expect(collected()).toBe('bca')
    expect(packs.own.map(({ id }) => id)).toEqual(['m'])
    expect(server.asked).toEqual([sent('b', 'c', 'a')])
    await server.answer(`PUT ${ORDER}`, undefined)
    expect(collected()).toBe('bca')
  })

  it('sends only the last of the orders made while one is on its way', async () => {
    await move(0, 2)
    await move(0, 1)
    await move(1, 2)
    expect(collected()).toBe('cab')
    expect(server.asked).toEqual([sent('b', 'c', 'a')])
    await server.answer(`PUT ${ORDER}`, undefined)
    expect(server.asked).toEqual([sent('b', 'c', 'a'), sent('c', 'a', 'b')])
    await server.answer(`PUT ${ORDER}`, undefined)
    expect(server.asked).toHaveLength(2)
  })

  it('goes back to the order the server has when one can not be saved, and says why', async () => {
    await move(0, 2)
    await move(0, 1)
    await server.answer(`PUT ${ORDER}`, undefined)
    await server.fail(`PUT ${ORDER}`, lost)
    expect(collected()).toBe('bca')
    expect(packs.error).toBe('No connection')
    await move(0, 1)
    expect(packs.error).toBe('')
    await server.fail(`PUT ${ORDER}`, lost)
    expect(collected()).toBe('bca')
  })

  it('goes back to an order that was made elsewhere and read since', async () => {
    await move(0, 2)
    await server.answer(`PUT ${ORDER}`, undefined)
    act(() => void packs.refresh())
    await server.answer(MINE, { limit: 5, packs: [packOf('c'), packOf('b'), packOf('a')] })
    await move(0, 2)
    expect(collected()).toBe('bac')
    await server.fail(`PUT ${ORDER}`, lost)
    expect(collected()).toBe('cba')
  })

  it('doesn’t go back while a newer order is still to be sent', async () => {
    await move(0, 2)
    await move(0, 1)
    await server.fail(`PUT ${ORDER}`, lost)
    expect(collected()).toBe('cba')
    expect(packs.error).toBe('')
    await server.fail(`PUT ${ORDER}`, lost)
    expect(collected()).toBe('abc')
    expect(packs.error).toBe('No connection')
  })

  it('takes a pack out once the server has; an order made meanwhile goes without it', async () => {
    await uncollect(1)
    expect(collected()).toBe('abc')
    expect(packs.leaving).toBe('b')
    await move(0, 2)
    expect(server.asked).toEqual(['DELETE /sticker-packs/b/collection'])
    await server.answer('DELETE /sticker-packs/b/collection', undefined)
    expect(collected()).toBe('ca')
    expect(packs.leaving).toBeNull()
    expect(server.asked.slice(1)).toEqual([sent('c', 'a')])
  })

  it('keeps a pack that could not be taken out, and says why', async () => {
    await uncollect(1)
    await server.fail('DELETE /sticker-packs/b/collection', lost)
    expect(collected()).toBe('abc')
    expect(packs.error).toBe('No connection')
    expect(packs.leaving).toBeNull()
  })

  it('says of each pack whether it was taken out', async () => {
    const said: boolean[] = []
    const take = (at: number) => act(async () => void packs.uncollect(packs.collection[at]).then((done) => said.push(done)))
    await take(1)
    await server.fail('DELETE /sticker-packs/b/collection', lost)
    await take(1)
    await server.answer('DELETE /sticker-packs/b/collection', undefined)
    expect(said).toEqual([false, true])
  })

  it('no longer says what went wrong once that was read', async () => {
    await uncollect(1)
    await server.fail('DELETE /sticker-packs/b/collection', lost)
    act(() => packs.quiet())
    expect(packs.error).toBe('')
  })
})
