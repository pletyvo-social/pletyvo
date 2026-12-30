import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { refreshUnreadMessages } from '@pletyvo/core/messages/unread'
import { MyProfileContext, type MyProfile, type MyProfileStore } from '@pletyvo/core/myProfile'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { INSTALL_CHOICE_KEY, offerInstall, rememberChoice } from '../lib/installPrompt'
import { ThemeProvider } from '../theme/ThemeProvider'
import { AppShell } from './AppShell'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await i18n.changeLanguage('en')
  signedIn({ accessToken: tokenFor('0193a1c2-7d4e-7000-8000-000000000009'), expiresIn: 900 })
  // The shell's own requests (friends, notifications, messages, the server) find nothing.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ statusCode: 404, errorCode: 'NOT_FOUND', message: 'Not found.' }), { status: 404 })),
  )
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

async function shell(admin: boolean, path = '/') {
  const profile = { username: 'olena', handle: '@olena@pletyvo.example', displayName: 'Olena', admin } as MyProfile
  const store = { profile, save: vi.fn() } as MyProfileStore
  await act(async () =>
    root.render(
      createElement(
        ThemeProvider,
        null,
        createElement(MyProfileContext, { value: store }, createElement(MemoryRouter, { initialEntries: [path] }, createElement(AppShell))),
      ),
    ),
  )
}

const sideNav = () => container.querySelector('nav[aria-label="Main menu"]')!
const accountMenu = async () => {
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Your profile"]')!.click())
  return [...container.querySelectorAll('[role="menu"] > li')].map((li) => (li.getAttribute('role') === 'separator' ? '—' : li.textContent))
}

describe('AppShell: the Moderation entry', () => {
  it('is set apart at the end of the side nav and in the account menu, for an administrator', async () => {
    await shell(true)

    expect(sideNav().querySelector('hr')).not.toBeNull()
    const link = [...sideNav().querySelectorAll('a')].at(-1)!
    expect(link.textContent).toBe('Moderation')
    expect(link.getAttribute('href')).toBe('/moderation')
    expect(await accountMenu()).toEqual(['My page', 'Settings', '—', 'Moderation', '—', 'Sign out'])
  })

  it('is not there for anyone else', async () => {
    await shell(false)

    expect(sideNav().querySelector('hr')).toBeNull()
    expect(sideNav().textContent).not.toContain('Moderation')
    expect(await accountMenu()).toEqual(['My page', 'Settings', 'Sign out'])
  })
})

describe('AppShell: the bottom menu', () => {
  const bottomNav = () => container.querySelector('nav[aria-label="Bottom menu"]')!

  it('counts the requests that wait beside the unread messages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('/conversations/unread-count')
          ? new Response(JSON.stringify({ messages: 2, requests: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
          : new Response(JSON.stringify({ statusCode: 404, errorCode: 'NOT_FOUND', message: 'Not found.' }), { status: 404 }),
      ),
    )
    await shell(false)
    await act(async () => refreshUnreadMessages())

    const link = bottomNav().querySelector('a[href="/messages"]')!
    expect(link.querySelector('[aria-hidden="true"]:not(svg)')?.textContent).toBe('3')
    expect(link.querySelector('.visually-hidden')?.textContent).toBe('2 unread, 1 request waits for an answer')
  })

  it('goes while an on-screen keyboard is open', async () => {
    const view = Object.assign(new EventTarget(), { height: 800, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { value: view, configurable: true })
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 800, configurable: true })
    try {
      await shell(false)
      const typing = () => container.querySelector('[data-typing]') !== null
      const change = (to: { height?: number; scale?: number }) =>
        act(() => {
          Object.assign(view, to)
          view.dispatchEvent(new Event('resize'))
        })
      expect(typing()).toBe(false)
      change({ height: 464 })
      expect(typing()).toBe(true)
      change({ height: 800 })
      expect(typing()).toBe(false)
      // Zoomed in: less of the page is in view, with no keyboard.
      change({ height: 400, scale: 2 })
      expect(typing()).toBe(false)
    } finally {
      Reflect.deleteProperty(window, 'visualViewport')
      Reflect.deleteProperty(document.documentElement, 'clientHeight')
    }
  })
})

describe('AppShell: the offer to install', () => {
  const offered = () => container.textContent!.includes('Add Pletyvo to your Home Screen')

  beforeEach(() => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
    )
    localStorage.removeItem(INSTALL_CHOICE_KEY)
    offerInstall()
  })

  afterEach(() => {
    act(() => rememberChoice('dismissed'))
    localStorage.removeItem(INSTALL_CHOICE_KEY)
    vi.restoreAllMocks()
  })

  it('comes after sign-in', async () => {
    await shell(false, '/feed')
    expect(offered()).toBe(true)
  })

  it('waits while messages are being set up', async () => {
    await shell(false, '/messages')
    expect(offered()).toBe(false)
  })
})
