import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { MyProfileContext, type MyProfileStore } from '../lib/myProfile'
import { clearSession, signedIn } from '../lib/session'
import { tokenFor } from '../test/session'
import type { ProfileView } from '../lib/views'
import { ProfilePage } from './ProfilePage'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const store = { profile: { username: 'admin', handle: '@admin@pletyvo.example', displayName: 'Admin' } } as unknown as MyProfileStore

/** The profile the server sends for a banned person: the name and handle only. */
const banned: ProfileView = {
  username: 'olena',
  handle: '@olena@pletyvo.example',
  url: 'https://pletyvo.example/users/olena',
  displayName: 'Olena',
  verified: false,
  summary: null,
  links: [],
  location: null,
  music: null,
  quote: null,
  appearance: { accent: 'sand', coverPattern: 'weave', layout: { sections: [] }, avatar: null, cover: null },
  counts: { posts: 0, groups: 0, friends: 0, photos: 0 },
  isOwner: false,
  banned: true,
  permissions: { post: false },
} as unknown as ProfileView

let container: HTMLDivElement
let root: Root

beforeEach(() => {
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

async function open(language: 'en' | 'uk') {
  await i18n.changeLanguage(language)
  signedIn({ accessToken: tokenFor('0193a1c2-7d4e-7000-8000-000000000009'), expiresIn: 900 })
  const fetch = vi.fn(async (url: string) =>
    url.endsWith('/profiles/olena')
      ? new Response(JSON.stringify(banned), { status: 200 })
      : new Response(JSON.stringify({ statusCode: 404, errorCode: 'PROFILE_NOT_FOUND', message: 'Not found.' }), { status: 404 }),
  )
  vi.stubGlobal('fetch', fetch)
  await act(async () =>
    root.render(
      createElement(
        MyProfileContext,
        { value: store },
        createElement(
          MemoryRouter,
          { initialEntries: ['/u/olena'] },
          createElement(Routes, null, createElement(Route, { path: '/u/:username', element: createElement(ProfilePage) })),
        ),
      ),
    ),
  )
  return fetch
}

describe('ProfilePage: a banned person', () => {
  it('shows a notice, their name and handle, and the banned picture', async () => {
    await open('en')

    expect(container.textContent).toContain('This account is banned on this server.')
    expect(container.querySelector('h1')!.textContent).toBe('Banned User')
    expect(container.textContent).not.toContain('Olena')
    expect(container.textContent).toContain('@olena@pletyvo.example')
    expect(container.querySelector('svg')).not.toBeNull()
  })

  it('in Ukrainian too, with no wall, photos or friends', async () => {
    const fetch = await open('uk')

    expect(container.textContent).toContain('Цей обліковий запис заблоковано на цьому сервері.')
    expect(container.querySelector('form, textarea')).toBeNull()
    expect(fetch.mock.calls.map(([url]) => url).filter((url) => url.includes('/albums'))).toEqual([])
  })
})
