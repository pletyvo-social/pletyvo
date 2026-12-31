import { device } from '@pletyvo/api-client/test/device'
import type { Pack } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readPickerTab, savePickerTab } from './stickers'
import { askedServer, type AskedServer } from './test/askedServer'
import { type StickerPicker, useStickerPicker } from './useStickerPicker'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

/** A pack with a sticker for each caption. */
const pack = (id: string, ...captions: (string | null)[]) =>
  ({ id, name: id, stickers: captions.map((caption, n) => ({ id: `${id}-${n}`, packId: id, url: '', smallUrl: '', caption })) }) as Pack

let root: Root
let picker: StickerPicker

function draw(group?: string, username = 'olena') {
  const Probe = () => {
    picker = useStickerPicker(username, group)
    return null
  }
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Probe)))
}
const shown = () => picker.shown.map(({ id }) => id)
const packs = () => picker.packs.map(({ id }) => id)

beforeEach(() => {
  server = askedServer()
})
afterEach(() => {
  act(() => root.unmount())
  device.reset()
})

describe('useStickerPicker', () => {
  it('opens on the first pack, and on the recent stickers once there are some', async () => {
    draw()
    expect(picker.status).toBe('loading')
    await server.answer('/stickers/picker', { packs: [pack('cats', 'A cat', null), pack('birds', 'An owl')] })
    expect(packs()).toEqual(['cats', 'birds'])
    expect([picker.tab, shown()]).toEqual(['cats', ['cats-0', 'cats-1']])
    act(() => picker.openTab('birds'))
    expect(shown()).toEqual(['birds-0'])
    picker.picked(picker.shown[0])

    act(() => root.unmount())
    draw()
    await server.answer('/stickers/picker', { packs: [pack('cats', 'A cat', null), pack('birds', 'An owl')] })
    expect([picker.tab, shown()]).toEqual(['recent', ['birds-0']])

    act(() => root.unmount())
    draw(undefined, 'taras')
    await server.answer('/stickers/picker', { packs: [pack('cats', 'A cat')] })
    expect(picker.tab).toBe('cats')
  })

  it('looks through the names of packs and the captions', async () => {
    draw()
    await server.answer('/stickers/picker', { packs: [pack('cats', 'Sleeping', null), pack('birds', 'Owl with a cat')] })
    act(() => picker.setQuery(' CAT '))
    expect(shown()).toEqual(['cats-0', 'cats-1', 'birds-0'])
    act(() => picker.openTab('birds'))
    expect([picker.query, shown()]).toEqual(['', ['birds-0']])
  })

  it('offers the packs of a group here with the person’s own, in one request', async () => {
    draw('kino')
    await server.answer('/stickers/picker?group=kino', { packs: [pack('mine'), pack('kino')] })
    expect(packs()).toEqual(['mine', 'kino'])
    expect(server.asked).toEqual(['GET /stickers/picker?group=kino'])
  })

  it('adds the packs of a group on another server when they come, and leaves them out when it does not answer', async () => {
    draw('@kino@b.example')
    await server.answer('/stickers/picker', { packs: [pack('mine')] })
    expect(packs()).toEqual(['mine'])
    await server.answer('/groups/%40kino%40b.example/stickers', { packs: [pack('theirs')] })
    expect(packs()).toEqual(['mine', 'theirs'])

    act(() => root.unmount())
    draw('@kino@b.example')
    await server.fail('/groups/%40kino%40b.example/stickers', new Error('silent'))
    await server.answer('/stickers/picker', { packs: [pack('mine')] })
    expect(packs()).toEqual(['mine'])
  })

  it('says when the person’s own can not be read, and reads them again', async () => {
    draw()
    await server.fail('/stickers/picker', new Error('down'))
    expect(picker).toMatchObject({ status: 'failed', packs: [], shown: [] })
    act(() => picker.retry())
    await server.answer('/stickers/picker', { packs: [pack('mine', 'A cat')] })
    expect(shown()).toEqual(['mine-0'])
  })
})

describe('the tab of emoji or stickers', () => {
  it('is the last one used, of those there are', () => {
    draw()
    expect(readPickerTab(['emoji', 'stickers'])).toBe('emoji')
    savePickerTab('stickers')
    expect(readPickerTab(['emoji', 'stickers'])).toBe('stickers')
    expect(readPickerTab(['emoji'])).toBe('emoji')
  })
})
