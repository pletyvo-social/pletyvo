import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { MyProfileContext, type MyProfile, type MyProfileStore } from '@pletyvo/core/myProfile'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { NewConversationDialog } from './NewConversationDialog'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('NewConversationDialog', () => {
  let host: HTMLDivElement
  let root: Root
  let show: (open: boolean) => void
  const onClose = vi.fn()

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    onClose.mockClear()
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 })))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const store = { profile: { username: 'olena', handle: '@olena@example.org' } as MyProfile, save: vi.fn() } as MyProfileStore
    show = (open) =>
      act(() =>
        root.render(
          createElement(
            MemoryRouter,
            null,
            createElement(MyProfileContext, { value: store }, createElement(NewConversationDialog, { open, onClose })),
          ),
        ),
      )
    show(true)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const dialog = () => host.querySelector('dialog')!
  /** A tap beside the dialog's box is a click on the dialog itself. */
  const tapBeside = () => act(() => dialog().click())
  const type = (text: string) =>
    act(() => {
      const field = host.querySelector('input')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })

  describe('friends', () => {
    /** Each path asked for, with the way to answer it. */
    let asked: { path: string; answer: (body: unknown, status?: number) => Promise<void> }[]
    const actor = (name: string) => ({ id: name, type: 'person', username: name, handle: `@${name}@example.org`, displayName: name, url: '', avatar: null })
    const page = (...names: string[]) => ({ items: names.map((name) => ({ actor: actor(name), friendship: 'friends' })), nextCursor: null })
    const offered = () => [...host.querySelectorAll('li b')].map((name) => name.textContent)
    const pause = (ms = 300) => act(() => vi.advanceTimersByTimeAsync(ms))
    /** The last thing asked for, its query in any order. */
    const query = () => Object.fromEntries(new URL(asked.at(-1)!.path, 'http://x').searchParams)

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
      asked = []
      vi.mocked(fetch).mockImplementation(
        (path) =>
          new Promise((resolve) =>
            asked.push({
              path: String(path),
              answer: (body, status = 200) => act(async () => resolve(new Response(JSON.stringify(body), { status }))),
            }),
          ),
      )
      show(false)
      show(true)
    })
    afterEach(() => {
      vi.useRealTimers()
      clearSession()
    })

    it('are asked for once typing pauses, and stay until others are found', async () => {
      await pause()
      expect(asked).toHaveLength(1)
      expect(asked[0].path).toContain('/friends?limit=8')
      await asked[0].answer(page('taras', 'iryna'))
      expect(offered()).toEqual(['taras', 'iryna'])

      type('i')
      await pause(200)
      type('ir')
      await pause(299)
      expect(asked).toHaveLength(1)
      await pause(1)
      expect(asked).toHaveLength(2)
      expect(query()).toEqual({ limit: '8', query: 'ir' })
      expect(offered()).toEqual(['taras', 'iryna'])
      type('iry')
      await pause()
      await asked[2].answer(page('iryna'))
      await asked[1].answer(page('irena'))
      expect(offered()).toEqual(['iryna'])
    })

    it('aren’t offered when they come after more was typed, or after the dialog closed', async () => {
      await pause()
      type('i')
      await asked[0].answer(page('taras'))
      expect(offered()).toEqual([])
      await pause()
      show(false)
      await asked[1].answer(page('iryna'))
      expect(offered()).toEqual([])
    })

    it('are asked for once more when the same is typed again', async () => {
      type('i')
      await pause()
      await asked[0].answer(page('iryna'))
      type('ir')
      type('i')
      await pause(299)
      expect(asked).toHaveLength(1)
      await pause(1)
      expect(asked).toHaveLength(2)
      expect(query()).toEqual({ limit: '8', query: 'i' })
      expect(offered()).toEqual(['iryna'])
    })

    it('go when they can’t be read, and are read again when the dialog opens again', async () => {
      await pause()
      await asked[0].answer(page('taras'))
      type('ta')
      await pause()
      await asked[1].answer({ statusCode: 500, errorCode: 'INTERNAL_SERVER_ERROR', message: 'x' }, 500)
      expect(offered()).toEqual([])

      show(false)
      await pause()
      show(true)
      await pause()
      expect(query()).toEqual({ limit: '8' })
      await asked[2].answer(page('taras'))
      expect(offered()).toEqual(['taras'])
    })

    it('aren’t searched for an address', async () => {
      type('@taras@example.com')
      await pause()
      expect(asked).toHaveLength(1)
      expect(query()).toEqual({ limit: '8' })
    })
  })

  it('closes on a tap beside it while nothing is typed', () => {
    tapBeside()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps a typed address on a tap beside it, and closes on Cancel', () => {
    type('@taras@example.com')
    tapBeside()
    expect(onClose).not.toHaveBeenCalled()
    expect(host.querySelector('input')!.value).toBe('@taras@example.com')

    act(() => [...host.querySelectorAll('button')].find((button) => button.textContent === 'Cancel')!.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("says to check a typed address when its server doesn't answer, and names the server", async () => {
    vi.mocked(fetch).mockImplementation(async () =>
      new Response(JSON.stringify({ statusCode: 502, errorCode: 'SERVER_UNREACHABLE', message: 'x' }), { status: 502 }),
    )
    type('@taras@exmaple.com')
    await act(async () => host.querySelector('form')!.requestSubmit())
    expect(host.querySelector('[role="alert"]')!.textContent!.trim()).toBe(
      "exmaple.com didn't answer. Check the address, or try again later.",
    )
  })
})
