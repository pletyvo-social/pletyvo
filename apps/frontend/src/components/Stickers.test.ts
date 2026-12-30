import { MyProfileContext, type MyProfile } from '@pletyvo/core/myProfile'
import { askedServer, type AskedServer } from '@pletyvo/core/test/askedServer'
import type { Pack } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { StickerPicker } from './Stickers'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const pack = (name: string) =>
  ({ id: name, name, stickers: [{ id: `s-${name}`, packId: name, url: '', smallUrl: `/${name}.webp`, caption: null }] }) as unknown as Pack
const packs = (...names: string[]) => ({ limit: 5, packs: names.map(pack) })

describe('StickerPicker', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    localStorage.clear()
    server = askedServer()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    document.body.replaceChildren()
  })

  async function open(at: string) {
    const me = { username: 'olena', handle: '@olena@pletyvo.test' } as MyProfile
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: [at] },
          createElement(
            MyProfileContext.Provider,
            { value: { profile: me, save: vi.fn() } },
            createElement(Routes, null, createElement(Route, { path: '/g?/:slug?', element: createElement(StickerPicker, { onPick: vi.fn() }) })),
          ),
        ),
      ),
    )
    await act(async () => host.querySelector('button')!.click())
  }
  const shown = () => [...document.querySelectorAll('[title]')].map((one) => one.getAttribute('title')).filter((title) => title?.startsWith('pack'))

  it('offers the packs of a group here with the person’s own, in one request', async () => {
    await open('/g/kino')
    await server.answer('/stickers/picker?group=kino', packs('pack-mine', 'pack-kino'))
    expect(shown()).toEqual(['pack-mine', 'pack-kino'])
    expect(server.asked).toEqual(['GET /stickers/picker?group=kino'])
  })

  it('adds the packs of a group on another server when they come', async () => {
    await open('/g/@kino@b.example')
    await server.answer('/stickers/picker', packs('pack-mine'))
    expect(shown()).toEqual(['pack-mine'])
    await server.answer('/groups/%40kino%40b.example/stickers', packs('pack-theirs'))
    expect(shown()).toEqual(['pack-mine', 'pack-theirs'])
    expect(server.asked).toHaveLength(2)
  })

  it('leaves them out when that server doesn’t answer', async () => {
    await open('/g/@kino@b.example')
    await server.fail('/groups/%40kino%40b.example/stickers', new Error('silent'))
    await server.answer('/stickers/picker', packs('pack-mine'))
    expect(shown()).toEqual(['pack-mine'])
  })
})
