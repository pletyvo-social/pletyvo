import { ApiError } from '@pletyvo/api-client/api'
import { uploadPicture } from '@pletyvo/api-client/media'
import type { Pack } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from './test/askedServer'
import { type PackFormOf, usePackForm } from './usePackForm'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))
vi.mock('@pletyvo/api-client/media', () => ({ uploadPicture: vi.fn() }))

const lost = new ApiError(0, 'NETWORK_ERROR', 'No connection')
const busyServer = new ApiError(429, 'TOO_MANY_REQUESTS', 'Too many requests')
const FILES = 'PNG, WebP or GIF · up to 512 × 512 px and 512 KB.'
const file = (name: string, type = 'image/png', size = 10) => {
  const made = new File(['x'], name, { type })
  Object.defineProperty(made, 'size', { value: size })
  return made
}
const forest = {
  id: 'p1',
  name: 'Forest',
  visibility: 'friends',
  stickers: ['a', 'b', 'c'].map((id) => ({ id, packId: 'p1', url: '', smallUrl: `/${id}.webp`, caption: id === 'a' ? 'Owl' : null })),
} as Pack

let root: Root
let form: ReturnType<typeof usePackForm>
/** Ends the upload under way. */
let up: { done: (picture: { id: string; smallUrl: string }) => void; failed: (error: unknown) => void }
const open = (of: PackFormOf) => act(() => root.render(createElement(() => ((form = usePackForm(of)), null))))
const add = (...files: File[]) => act(async () => void form.add(files))
const uploaded = (id: string) => act(async () => up.done({ id, smallUrl: `/${id}.webp` }))
const items = () => form.items.map(({ id, mediaId }) => id ?? mediaId)
const outcome = async (work: () => Promise<boolean>, answer: () => Promise<void>) => {
  let done: boolean | undefined
  await act(async () => void work().then((is) => (done = is)))
  await answer()
  return done
}

beforeEach(() => {
  server = askedServer()
  vi.mocked(uploadPicture)
    .mockReset()
    .mockImplementation(() => new Promise((done, failed) => (up = { done, failed })))
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

describe('a new pack', () => {
  it('needs a name and a sticker, and goes with its captions in order', async () => {
    open({ limit: 5 })
    expect([form.canSave, form.changed, form.visibility]).toEqual([false, false, 'public'])
    act(() => form.setName('Forest'))
    expect([form.canSave, form.changed]).toEqual([false, true])
    await add(file('1'), file('2'))
    expect(form.progress).toBe('1 / 2')
    expect(vi.mocked(uploadPicture).mock.calls).toEqual([['sticker', expect.objectContaining({ name: '1' })]])
    await uploaded('m1')
    expect(form.progress).toBe('2 / 2')
    await uploaded('m2')
    expect(form.items.map(({ src }) => src)).toEqual(['/m1.webp', '/m2.webp'])
    act(() => form.caption(form.items[1], 'Leaf'))
    act(() => form.move(1, 0))
    act(() => form.setVisibility('private'))
    expect(form.canSave).toBe(true)
    expect(await outcome(form.save, () => server.answer('POST /sticker-packs', forest))).toBe(true)
    expect(server.asked).toEqual([
      'POST /sticker-packs {"name":"Forest","visibility":"private","stickers":[{"mediaId":"m2","caption":"Leaf"},{"mediaId":"m1","caption":""}]}',
    ])
  })

  it('is a group’s, for its members', async () => {
    open({ limit: 5, group: 'choir' })
    act(() => form.setName('Choir'))
    await add(file('1'))
    await uploaded('m1')
    await outcome(form.save, async () => undefined)
    expect(server.asked).toEqual(['POST /groups/choir/sticker-packs {"name":"Choir","stickers":[{"mediaId":"m1","caption":""}]}'])
  })
})

describe('a pack there is', () => {
  it('goes with the ids of the stickers it keeps', async () => {
    open({ limit: 5, pack: forest })
    act(() => form.setName('  '))
    expect(form.canSave).toBe(false)
    act(() => form.setName('Forest'))
    expect([form.changed, form.canSave]).toEqual([false, true])
    act(() => form.remove(form.items[1]))
    expect(form.changed).toBe(true)
    expect(await outcome(form.save, () => server.answer('PATCH /sticker-packs/p1', forest))).toBe(true)
    expect(server.asked).toEqual([
      'PATCH /sticker-packs/p1 {"name":"Forest","visibility":"friends","stickers":[{"id":"a","caption":"Owl"},{"id":"c","caption":""}]}',
    ])
  })

  it.each([
    ['a caption', () => form.caption(form.items[1], 'Leaf')],
    ['the order', () => form.move(1, 2)],
    ['who sees it', () => form.setVisibility('public')],
    ['its name', () => form.setName('Woods')],
  ])('knows that %s changed', async (_, change) => {
    open({ limit: 5, pack: forest })
    act(change)
    expect(form.changed).toBe(true)
  })

  it('stays with the reason when it can’t be saved or deleted', async () => {
    open({ limit: 5, pack: forest })
    expect(await outcome(form.save, () => server.fail('PATCH /sticker-packs/p1', lost))).toBe(false)
    expect([form.error, form.notAdded, form.busy]).toEqual(['No connection', 0, false])
    expect(await outcome(form.deletePack, () => server.fail('DELETE /sticker-packs/p1', lost))).toBe(false)
    expect(form.error).toBe('No connection')
    expect(await outcome(form.deletePack, () => server.answer('DELETE /sticker-packs/p1', undefined))).toBe(true)
  })
})

describe('adding stickers', () => {
  it('takes the files that can go in, as many as fit, and says once why the others can’t', async () => {
    open({ limit: 5, pack: forest })
    await add(file('big', 'image/png', 524289), file('photo', 'image/jpeg'), file('1'), file('2'), file('3'))
    expect(form.progress).toBe('1 / 2')
    await act(async () => up.failed(lost))
    await uploaded('m2')
    expect(items()).toEqual(['a', 'b', 'c', 'm2'])
    expect(form.error).toBe(`${FILES} No connection Didn’t fit in the pack — 1`)
    expect(form.notAdded).toBe(4)
    await add(file('4'))
    await uploaded('m4')
    expect([form.error, form.notAdded]).toEqual(['', 0])
  })

  it.each([
    [413, 'PAYLOAD_TOO_LARGE'],
    [415, 'UNSUPPORTED_MEDIA_TYPE'],
    [400, 'INVALID_IMAGE'],
  ])('doesn’t name the kinds and sizes a second time when the server refuses one too (%i)', async (status, code) => {
    const refused = new ApiError(status, code, 'A sticker has at most 512 × 512 pixels.')
    open({ limit: 5 })
    await add(file('photo', 'image/jpeg'), file('1'))
    await act(async () => up.failed(refused))
    expect([form.error, form.notAdded]).toEqual([FILES, 2])
    // Alone the server's words say more.
    await add(file('1'))
    await act(async () => up.failed(refused))
    expect([form.error, form.notAdded]).toEqual(['A sticker has at most 512 × 512 pixels.', 1])
  })

  it('holds as many as the server lets it', async () => {
    open({ limit: 4, pack: forest })
    expect(form.full).toBe(false)
    await add(file('1'), file('2'), file('3'))
    await uploaded('m1')
    expect(items()).toEqual(['a', 'b', 'c', 'm1'])
    expect(form.error).toBe('Didn’t fit in the pack — 2')
    expect(form.full).toBe(true)
  })

  it('has no end where the server sets none', async () => {
    open({ limit: 0, pack: forest })
    await add(file('1'))
    await uploaded('m1')
    expect([form.full, form.room, items().length]).toEqual([false, Infinity, 4])
  })

  it('waits a minute when the server takes no more for now', async () => {
    vi.useFakeTimers()
    open({ limit: 5 })
    await add(file('1'))
    await act(async () => up.failed(busyServer))
    expect(form.progress).toBe('Upload limit reached. Resuming in one minute…')
    expect(uploadPicture).toHaveBeenCalledOnce()
    await act(async () => void vi.advanceTimersByTime(61_000))
    expect(uploadPicture).toHaveBeenCalledTimes(2)
    await uploaded('m1')
    expect([items(), form.busy, form.error]).toEqual([['m1'], false, ''])
  })

  it('stops with the form', async () => {
    open({ limit: 5 })
    await add(file('1'), file('2'))
    act(() => root.unmount())
    await uploaded('m1')
    expect(uploadPicture).toHaveBeenCalledOnce()
    root = createRoot(document.createElement('div'))
  })
})
