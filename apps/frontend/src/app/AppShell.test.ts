import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { MyProfileContext, type MyProfile, type MyProfileStore } from '../lib/myProfile'
import { clearSession, signedIn } from '../lib/session'
import { tokenFor } from '../test/session'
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

async function shell(admin: boolean) {
  const profile = { username: 'olena', handle: '@olena@pletyvo.example', displayName: 'Olena', admin } as MyProfile
  const store = { profile, save: vi.fn() } as MyProfileStore
  await act(async () =>
    root.render(
      createElement(
        ThemeProvider,
        null,
        createElement(MyProfileContext, { value: store }, createElement(MemoryRouter, null, createElement(AppShell))),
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
