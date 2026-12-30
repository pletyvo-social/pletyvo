import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RequireSignedOut } from './RequireSignedOut'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

async function open(path: string) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(
          Routes,
          null,
          createElement(
            Route,
            { element: createElement(RequireSignedOut) },
            createElement(Route, { path: 'login', element: 'the login form' }),
            createElement(Route, { path: 'register', element: 'the sign-up form' }),
          ),
          createElement(Route, { path: 'feed', element: 'the feed' }),
        ),
      ),
    ),
  )
}

/** This tab's token ran out, and nobody told it that the sign-in is over: as after a reload, the refresh cookie says. */
const outOfToken = () => signedIn({ accessToken: tokenFor('olena'), expiresIn: 0 })

const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }))

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  clearSession()
  vi.unstubAllGlobals()
})

describe('RequireSignedOut', () => {
  it.each(['/login', '/register'])('leads someone signed in from %s to the feed, asking nothing', async (path) => {
    const fetch = answer({})
    vi.stubGlobal('fetch', fetch)
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    await open(path)
    expect(container.textContent).toBe('the feed')
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['/login', '/register'])('leads them from %s with no token in memory, by the refresh cookie', async (path) => {
    outOfToken()
    vi.stubGlobal('fetch', answer({ accessToken: tokenFor('olena'), expiresIn: 900 }))
    await open(path)
    expect(container.textContent).toBe('the feed')
  })

  it('shows the form at once when this tab knows nobody is signed in', async () => {
    clearSession('signedOut')
    const fetch = answer({})
    vi.stubGlobal('fetch', fetch)
    await open('/login')
    expect(container.textContent).toBe('the login form')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('shows the form to someone whose sign-in is over', async () => {
    outOfToken()
    vi.stubGlobal('fetch', answer({ statusCode: 401, errorCode: 'SESSION_ENDED', message: 'Ended.' }, 401))
    await open('/login')
    expect(container.textContent).toBe('the login form')
  })

  it('shows the form when the server can’t be asked', async () => {
    outOfToken()
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('offline'))))
    await open('/register')
    expect(container.textContent).toBe('the sign-up form')
  })

  it('shows the form when another tab signed in as someone else', async () => {
    outOfToken()
    vi.stubGlobal('fetch', answer({ accessToken: tokenFor('taras'), expiresIn: 900 }))
    await open('/login')
    expect(container.textContent).toBe('the login form')
  })
})
