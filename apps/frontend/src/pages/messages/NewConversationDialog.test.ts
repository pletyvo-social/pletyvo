import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { MyProfileContext, type MyProfile, type MyProfileStore } from '../../lib/myProfile'
import { NewConversationDialog } from './NewConversationDialog'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('NewConversationDialog', () => {
  let host: HTMLDivElement
  let root: Root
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
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(MyProfileContext, { value: store }, createElement(NewConversationDialog, { open: true, onClose })),
        ),
      ),
    )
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
