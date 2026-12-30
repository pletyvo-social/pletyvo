import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { RegisterPage } from '../pages/RegisterPage'
import { RulesPage } from '../pages/RulesPage'
import { AuthLayout } from './AuthLayout'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const INSTANCE = {
  name: 'Pletyvo',
  domain: 'pletyvo.example',
  registrationOpen: true,
  captcha: null,
  push: null,
  video: { maxBytes: 1000, maxSeconds: 60 },
  rules: ['Be kind.', 'No spam.'],
}

let container: HTMLDivElement
let root: Root
const fetch = vi.fn(async (url: string) =>
  url.endsWith('/instance')
    ? new Response(JSON.stringify(INSTANCE))
    : new Response(JSON.stringify({ statusCode: 401, errorCode: 'UNAUTHORIZED', message: 'Sign in.' }), { status: 401 }),
)

const open = (path: string) =>
  act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(
          Routes,
          null,
          createElement(
            Route,
            { element: createElement(AuthLayout) },
            createElement(Route, { path: 'login', element: 'the login form' }),
            createElement(Route, { path: 'register', element: createElement(RegisterPage) }),
            createElement(Route, { path: 'rules', element: createElement(RulesPage) }),
          ),
        ),
      ),
    ),
  )

beforeEach(async () => {
  await i18n.changeLanguage('en')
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

const asideLink = () => container.querySelector<HTMLAnchorElement>('aside a[href="/rules"]')
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('dialog[open] button')]
const labels = () => buttons().map((b) => b.textContent)
const box = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!

describe('AuthLayout: the rules beside the form', () => {
  it('offers to accept them while the sign-up form asks to, and ticks its box', async () => {
    await open('/register')
    await act(async () => asideLink()!.click())
    expect(labels()).toEqual(['Close', 'Accept'])
    await act(async () => buttons()[1].click())
    expect(box().checked).toBe(true)
    expect(document.activeElement).toBe(box())
    await act(async () => asideLink()!.click())
    expect(labels()).toEqual(['Close'])
  })

  it('only shows them where nothing asks to accept them', async () => {
    await open('/login')
    await act(async () => asideLink()!.click())
    expect(labels()).toEqual(['Close'])
  })
})

describe('a sign-up page asked for as closed, in development', () => {
  const closed = () => container.querySelector('main input[type="email"]') === null

  it('shows so while its address says it, whatever the server answers', async () => {
    await open('/register')
    expect(closed()).toBe(false)
    act(() => root.unmount())
    root = createRoot(container)
    history.replaceState(null, '', '/register?registration=closed')
    try {
      await open('/register?registration=closed')
      expect(closed()).toBe(true)
    } finally {
      history.replaceState(null, '', '/')
    }
  })
})

describe('RulesPage', () => {
  const back = () => [...container.querySelectorAll('main a')].map((a) => [a.textContent, a.getAttribute('href')])

  it('leads a guest to sign-up', async () => {
    await open('/rules')
    expect(container.querySelectorAll('main li')).toHaveLength(2)
    expect(back()).toEqual([['Back to sign-up', '/register']])
  })

  it('leads someone signed in to the feed', async () => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    await open('/rules')
    expect(back()).toEqual([['Back to the feed', '/feed']])
  })
})
