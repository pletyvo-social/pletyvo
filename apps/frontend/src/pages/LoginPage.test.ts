import { clearSession } from '@pletyvo/api-client/session'
import { InstanceContext, type InstanceInfo } from '@pletyvo/core/instance'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { LoginPage } from './LoginPage'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const instance: InstanceInfo = {
  name: 'Pletyvo',
  host: 'pletyvo.example',
  registrationOpen: true,
  captcha: null,
  pushKey: null,
  video: { maxBytes: 100 * 1024 * 1024, maxSeconds: 1800 },
  rules: [],
}

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await i18n.changeLanguage('en')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root.render(
      createElement(InstanceContext.Provider, { value: instance }, createElement(MemoryRouter, null, createElement(LoginPage))),
    ),
  )
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  clearSession()
  vi.unstubAllGlobals()
})

function type(name: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function signInAnswered(body: unknown, status: number) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))
  act(() => {
    type('email', 'olena@example.com')
    type('password', 'secret-secret')
  })
  await act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
}

describe('LoginPage: a blocked account', () => {
  it('says until when, and the reason the administrators gave', async () => {
    const until = '2026-12-21T14:00:00.000Z'
    await signInAnswered(
      { statusCode: 403, errorCode: 'ACCOUNT_BLOCKED', message: 'Blocked.', block: { until, reason: 'Spam in comments' } },
      403,
    )

    const alert = container.querySelector('[role="alert"]')!
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeStyle: 'short' }).format(new Date(until))
    expect(alert.textContent).toContain(`Your account is blocked until ${date}.`)
    expect(alert.textContent).toContain('Reason from the administrators:')
    expect(alert.textContent).toContain('Spam in comments')
  })
})
