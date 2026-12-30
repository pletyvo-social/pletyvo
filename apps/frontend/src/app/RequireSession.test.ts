import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { RequireSession } from './RequireSession'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

async function render() {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root.render(createElement(MemoryRouter, null, createElement(RequireSession, null, createElement('p', null, 'the app')))),
  )
}

const text = () => container.textContent ?? ''

beforeEach(async () => {
  await i18n.changeLanguage('uk')
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  clearSession()
  vi.unstubAllGlobals()
})

describe('RequireSession', () => {
  it('says to reload when the refresh brings an account another tab signed in as', async () => {
    // Olena's tab, back from a page outside the app after her token expired.
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 0 })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ accessToken: tokenFor('taras'), expiresIn: 900 }))))
    await render()
    expect(text()).toContain('В іншій вкладці ви увійшли в інший акаунт. Перезавантажте сторінку, щоб продовжити.')
    expect(text()).not.toContain('the app')
  })

  it('still says when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('offline'))))
    await render()
    expect(text()).toContain('Не вдається зв’язатися з сервером')
  })

  it('opens the app once the refresh brings a token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ accessToken: tokenFor('olena'), expiresIn: 900 }))))
    await render()
    expect(text()).toBe('the app')
  })
})
