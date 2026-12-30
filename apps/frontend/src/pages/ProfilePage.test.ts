import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { MyProfileContext, type MyProfileStore } from '@pletyvo/core/myProfile'
import type { ProfileView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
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

/** What the server answers, by the end of the path; anything else is 404. */
type Answers = Record<string, unknown>

async function open(language: 'en' | 'uk', path = '/u/olena', answers: Answers = { '/profiles/olena': banned }) {
  await i18n.changeLanguage(language)
  signedIn({ accessToken: tokenFor('0193a1c2-7d4e-7000-8000-000000000009'), expiresIn: 900 })
  const fetch = vi.fn(async (url: string) => {
    const at = url.split('?')[0]
    const found = Object.entries(answers).find(([end]) => at.endsWith(end))
    return found
      ? new Response(JSON.stringify(found[1]), { status: 200 })
      : new Response(JSON.stringify({ statusCode: 404, errorCode: 'PROFILE_NOT_FOUND', message: 'Not found.' }), { status: 404 })
  })
  vi.stubGlobal('fetch', fetch)
  await act(async () =>
    root.render(
      createElement(
        MyProfileContext,
        { value: store },
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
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

describe('ProfilePage: a profile for friends only', () => {
  const closed = { ...banned, banned: false, friendsOnly: true, friendship: 'none' } as ProfileView

  it('shows someone else whose it is, and a way to ask to be friends', async () => {
    const fetch = await open('en', '/u/olena', { '/profiles/olena': closed })

    expect(container.querySelector('h1')!.textContent).toBe('Olena')
    expect(container.textContent).toContain('Only friends can see this profile.')
    expect(container.textContent).toContain(i18n.t('friends.add'))
    expect(container.querySelector('form, textarea')).toBeNull()
    expect(fetch.mock.calls.map(([url]) => url).filter((url) => url.includes('/albums'))).toEqual([])
  })

  it('opens once they are friends', async () => {
    const answers: Answers = {
      '/profiles/olena': { ...closed, friendship: 'incoming' },
      '/accept': { friendship: 'friends' },
      '/walls/olena/posts': { items: [], nextCursor: null },
    }
    await open('uk', '/u/olena', answers)
    expect(container.textContent).toContain('Цей профіль бачать лише друзі.')

    answers['/profiles/olena'] = { ...banned, banned: false, friendship: 'friends', summary: 'My bio' }
    const accept = [...container.querySelectorAll('button')].find((b) => b.textContent === i18n.t('friends.accept'))!
    await act(async () => accept.click())
    expect(container.textContent).toContain('My bio')
  })
})

/** Olena, on another Pletyvo server: her page as her server shows it to the viewer, through this one. */
const remote: ProfileView = {
  username: '@olena@b.example',
  handle: '@olena@b.example',
  url: 'https://b.example/users/olena',
  displayName: 'Olena',
  verified: false,
  summary: 'Weaves baskets.',
  links: [],
  location: null,
  music: null,
  quote: null,
  appearance: { accent: 'sand', coverPattern: 'weave', layout: { sections: ['wall'] }, avatar: null, cover: null },
  counts: { posts: 3, groups: 1, friends: 5, photos: 2, stickerPacks: 2 },
  isOwner: false,
  banned: false,
  friendship: 'friends',
  permissions: { post: false },
  createdAt: '2026-12-01T00:00:00.000Z',
} as unknown as ProfileView

const HANDLE = encodeURIComponent('@olena@b.example')
const noAlbums = { items: [], fromPosts: { photoCount: 0, previews: [] }, recent: [], canCreate: false }
const noPosts = { items: [], nextCursor: null }

/** Her page, with the answers given in place of the usual ones. */
const openRemote = (language: 'en' | 'uk', view: ProfileView) =>
  open(language, '/u/@olena@b.example', {
    [`/profiles/${HANDLE}`]: view,
    [`/profiles/${HANDLE}/albums`]: noAlbums,
    [`/walls/${HANDLE}/posts`]: noPosts,
  })

const links = () => [...container.querySelectorAll('a')]
const notes = () => [...container.querySelectorAll('[role="status"]')].map((note) => note.textContent)

describe('ProfilePage: a person of another server', () => {
  it('hides editing and stickers; the friends count is no link, photos open by her address', async () => {
    const fetch = await openRemote('en', remote)

    expect(fetch.mock.calls.map(([url]) => url)).toContain(`/api/v1/profiles/${HANDLE}`)
    expect(container.querySelector('h1')!.textContent).toBe('Olena')
    expect(container.textContent).toContain('@olena@b.example')
    expect(container.textContent).not.toContain('Edit')
    expect(container.textContent).not.toContain('Customize')
    expect(links().some((a) => a.getAttribute('href')?.startsWith('/me'))).toBe(false)
    expect(links().some((a) => a.getAttribute('href')?.includes('stickers'))).toBe(false)
    expect(container.textContent).not.toContain('sticker')
    expect(container.textContent).toContain('5 friends')
    expect(links().some((a) => a.textContent?.includes('friends'))).toBe(false)
    expect(links().find((a) => a.textContent?.includes('2 photos'))?.getAttribute('href')).toBe('/u/@olena@b.example/photos')
    // Her wall isn't written on from here: no composer, and no claim that she closed it.
    expect(container.querySelector('form, textarea')).toBeNull()
    expect(container.textContent).not.toContain('doesn’t take posts from others')
  })

  it('names her by the name part of her address when she has no display name', async () => {
    await openRemote('en', { ...remote, displayName: null })

    expect(container.querySelector('h1')!.textContent).toBe('olena')
    const avatar = [...container.querySelectorAll<HTMLElement>('span[aria-hidden="true"]')].find(
      (span) => span.style.getPropertyValue('--avatar-size') === '128px',
    )
    expect(avatar!.textContent).toBe('O')
    expect(container.textContent).toContain('@olena@b.example')
  })

  it('shows the unreachable note, and no counts it can\'t know', async () => {
    await openRemote('en', {
      ...remote,
      counts: { posts: 0, groups: 0, friends: 0, photos: 0, stickerPacks: 0 },
      unreachable: true,
    })

    expect(notes()).toContain("b.example isn't answering; showing what this server knows.")
    expect(container.textContent).toContain('Weaves baskets.')
    expect(container.textContent).not.toContain('0 friends')
    expect(container.textContent).not.toContain('0 photos')
    expect(container.textContent).not.toContain('0 posts')
  })

  it('shows the unreachable note in Ukrainian too', async () => {
    await openRemote('uk', { ...remote, unreachable: true })

    expect(notes()).toContain('b.example не відповідає: показано те, що відомо цьому серверу.')
  })

  it('shows the elsewhere link, with the basics only', async () => {
    const view = { ...remote, counts: { posts: 0, groups: 0, friends: 0, photos: 0, stickerPacks: 0 }, elsewhere: true }
    const fetch = await openRemote('en', view)

    expect(container.querySelector('h1')!.textContent).toBe('Olena')
    expect(container.textContent).toContain('@olena@b.example')
    expect(container.textContent).toContain('Weaves baskets.')
    expect(container.textContent).toContain('Their full page is on b.example.')
    const link = links().find((a) => a.textContent === 'Open it on b.example')!
    expect(link.getAttribute('href')).toBe('https://b.example/users/olena')
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener noreferrer')
    // No wall, counts, buttons or photos.
    expect(container.querySelector('h2, button, form')).toBeNull()
    expect(container.textContent).not.toContain('Wall')
    expect(container.textContent).not.toContain('friends')
    expect(fetch.mock.calls.map(([url]) => url).filter((url) => url.includes('/albums'))).toEqual([])
  })

  it('shows the elsewhere link in Ukrainian too', async () => {
    await openRemote('uk', { ...remote, elsewhere: true })

    expect(container.textContent).toContain('Повна сторінка цієї людини — на b.example.')
    expect(links().some((a) => a.textContent === 'Відкрити на b.example')).toBe(true)
  })
})
