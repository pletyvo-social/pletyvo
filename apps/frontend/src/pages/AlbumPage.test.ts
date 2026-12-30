import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { uploadAlbumPhoto } from '@pletyvo/core/albums'
import type { AlbumView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { heic, jpeg, pick, stubPictures } from '../test/pictures'
import { readHeic } from '../lib/heic'
import { AlbumPage } from './AlbumPage'

vi.mock('../lib/heic', async (original) => ({ ...(await original<object>()), readHeic: vi.fn() }))
vi.mock('@pletyvo/core/albums', async (original) => ({ ...(await original<object>()), uploadAlbumPhoto: vi.fn() }))

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const image = (n: number) => ({
  id: `i${n}`,
  url: `https://pletyvo.example/media/${n}/full.webp`,
  smallUrl: `https://pletyvo.example/media/${n}/small.webp`,
  width: 800,
  height: 600,
  blurhash: null,
  altText: null,
})

/** An album of Olena, on another server, who has no display name there. */
const album: AlbumView = {
  id: 'a1',
  title: 'Kiln day',
  description: null,
  cover: image(1),
  previews: [image(1)],
  photoCount: 1,
  createdAt: '2026-12-22T10:00:00.000Z',
  updatedAt: '2026-12-22T10:00:00.000Z',
  owner: { username: '@olena@b.example:3111', handle: '@olena@b.example:3111', displayName: null },
  isOwner: false,
  coverChosen: false,
  photos: [{ image: image(1), caption: null, addedAt: '2026-12-22T10:00:00.000Z' }],
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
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

async function open(language: 'en' | 'uk', shown = album) {
  await i18n.changeLanguage(language)
  signedIn({ accessToken: tokenFor('0193a1c2-7d4e-7000-8000-000000000009'), expiresIn: 900 })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(shown), { status: 200 })),
  )
  await act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/albums/a1'] },
        createElement(Routes, null, createElement(Route, { path: '/albums/:id', element: createElement(AlbumPage) })),
      ),
    ),
  )
}

describe('AlbumPage: an album of a person of another server without a display name', () => {
  it('names her by the name part of her address, back to her photos and in the viewer', async () => {
    await open('en')

    expect(container.querySelector('a')!.textContent).toBe('olena · photos')
    act(() => container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click())
    const viewer = container.querySelector('dialog')!
    expect(viewer.querySelector('h2')!.textContent).toBe('olena')
    expect(viewer.textContent).not.toContain('@olena@')
  })

  it('in Ukrainian too', async () => {
    await open('uk')

    expect(container.querySelector('a')!.textContent).toBe('olena · фото')
  })
})

describe('AlbumPage: HEIC photos', () => {
  it('uploads them as JPEGs, in their order, and names one that can not be read', async () => {
    stubPictures()
    const [made, plain] = [jpeg('1.jpg'), jpeg('3.jpg')]
    vi.mocked(readHeic).mockResolvedValueOnce(made).mockResolvedValueOnce(null)
    vi.mocked(uploadAlbumPhoto).mockReturnValue(new Promise(() => undefined))
    await open('en', { ...album, isOwner: true })
    await pick(container, [heic('1.heic'), heic('2.heic'), plain])
    expect(vi.mocked(uploadAlbumPhoto).mock.calls.map(([file]) => file)).toEqual([made, plain])
    expect(container.textContent).toContain('“2.heic” couldn’t be opened as a picture.')
    const add = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Add photos')
    expect(add?.disabled).toBe(false)
  })

  it('uploads three at a time, however many are picked with one', async () => {
    stubPictures()
    vi.mocked(uploadAlbumPhoto).mockReset().mockReturnValue(new Promise(() => undefined))
    vi.mocked(readHeic).mockResolvedValue(jpeg())
    await open('en', { ...album, isOwner: true })
    await pick(container, [heic(), ...Array.from({ length: 19 }, (_, n) => jpeg(`${n}.jpg`))])
    expect(uploadAlbumPhoto).toHaveBeenCalledTimes(3)
  })
})
