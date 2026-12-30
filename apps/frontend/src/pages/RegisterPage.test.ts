import { clearSession } from '@pletyvo/api-client/session'
import { InstanceContext, type InstanceInfo } from '@pletyvo/core/instance'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { RegisterPage } from './RegisterPage'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const instance: InstanceInfo = {
  name: 'Pletyvo',
  host: 'pletyvo.example',
  registrationOpen: true,
  captcha: null,
  pushKey: null,
  video: { maxBytes: 100 * 1024 * 1024, maxSeconds: 1800 },
  rules: ['Be kind.', 'No spam.'],
}

let container: HTMLDivElement
let root: Root
const fetch = vi.fn(async () => new Response(JSON.stringify({ statusCode: 409, errorCode: 'NAME_TAKEN', message: 'Taken.' }), { status: 409 }))

const render = (info: InstanceInfo) =>
  act(async () =>
    root.render(createElement(InstanceContext.Provider, { value: info }, createElement(MemoryRouter, null, createElement(RegisterPage)))),
  )

beforeEach(async () => {
  await i18n.changeLanguage('en')
  fetch.mockClear()
  vi.stubGlobal('fetch', fetch)
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  clearSession()
  vi.unstubAllGlobals()
})

const type = (name: string, value: string) =>
  act(async () => {
    const input = container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const fill = async () => {
  await type('username', 'olena')
  await type('email', 'olena@example.org')
  await type('new-password', 'correct horse')
}
const submit = () => act(async () => container.querySelector('form')!.requestSubmit())
const box = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')
const link = () => container.querySelector<HTMLAnchorElement>('a[href="/rules"]')!
const dialog = () => document.querySelector('dialog[open]')
const press = (label: string) =>
  act(async () => [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === label)!.click())

describe('RegisterPage: the server rules', () => {
  it('opens them over the form, and leaves what was typed and the box alone', async () => {
    await render(instance)
    await type('username', 'olena')
    expect(dialog()).toBeNull()
    await act(async () => link().click())
    expect([...dialog()!.querySelectorAll('li')].map((li) => li.textContent)).toEqual(instance.rules)
    await press('Close')
    expect(dialog()).toBeNull()
    expect(box()!.checked).toBe(false)
    expect(container.querySelector<HTMLInputElement>('input[name="username"]')!.value).toBe('olena')
  })

  it('leaves a click for a new tab to the browser', async () => {
    await render(instance)
    let prevented = true
    // Seen after React, which listens at the root; stopped there, as jsdom can't navigate.
    const seen = (e: Event) => {
      prevented = e.defaultPrevented
      e.preventDefault()
    }
    window.addEventListener('click', seen, { once: true })
    await act(async () => link().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })))
    expect(prevented).toBe(false)
    expect(dialog()).toBeNull()
  })

  it('accepts them from the dialog, which takes the message to accept them away', async () => {
    await render(instance)
    await fill()
    await submit()
    expect(container.textContent).toContain('Accept the server rules to continue.')
    expect(fetch).not.toHaveBeenCalled()
    await act(async () => link().click())
    await press('Accept')
    expect(dialog()).toBeNull()
    expect(box()!.checked).toBe(true)
    // There, where its new state is read out.
    expect(document.activeElement).toBe(box())
    expect(container.textContent).not.toContain('Accept the server rules to continue.')
    await submit()
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('asks for nothing on a server without rules', async () => {
    await render({ ...instance, rules: [] })
    expect(box()).toBeNull()
    await fill()
    await submit()
    expect(fetch).toHaveBeenCalledOnce()
  })
})
