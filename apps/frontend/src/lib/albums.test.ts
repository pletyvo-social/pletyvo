import { afterEach, describe, expect, it, vi } from 'vitest'
import { tokenFor } from '../test/session'
import { addPhotos, type AlbumList, inTurns, photosPath, photoTotals, pickPhotos } from './albums'
import { clearSession, signedIn } from './session'

const file = (name: string, type = 'image/jpeg', size = 1000) => new File([new Uint8Array(size)], name, { type })

describe('photosPath', () => {
  it('is /me/photos for the user, else under the person', () => {
    expect(photosPath(undefined)).toBe('/me/photos')
    expect(photosPath('olena')).toBe('/u/olena/photos')
  })
})

describe('photoTotals', () => {
  const list = (counts: number[], fromPosts: number): AlbumList => ({
    items: counts.map((photoCount, n) => ({
      id: String(n),
      title: `Album ${n}`,
      description: null,
      cover: null,
      previews: [],
      photoCount,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    })),
    fromPosts: { photoCount: fromPosts, previews: [] },
    recent: [],
    canCreate: false,
  })

  it('counts «from posts» as an album when it has photos', () => {
    expect(photoTotals(list([18, 26], 42))).toEqual({ photos: 86, albums: 3 })
    expect(photoTotals(list([18, 0], 0))).toEqual({ photos: 18, albums: 2 })
    expect(photoTotals(list([], 0))).toEqual({ photos: 0, albums: 0 })
  })
})

describe('pickPhotos', () => {
  it('keeps the pictures that fit, in order, and says why the rest don’t', () => {
    const picked = pickPhotos(
      [file('a.jpg'), file('notes.pdf', 'application/pdf'), file('b.png', 'image/png'), file('huge.jpg', 'image/jpeg', 11 * 1024 * 1024), file('c.webp', 'image/webp')],
      2,
    )
    expect(picked.accepted.map((f) => f.name)).toEqual(['a.jpg', 'b.png'])
    expect(picked.problems).toEqual([
      { key: 'type', name: 'notes.pdf' },
      { key: 'size', name: 'huge.jpg' },
    ])
    expect(picked.overflow).toBe(1)
  })
})

describe('inTurns', () => {
  it('runs a few at a time and keeps the results in order', async () => {
    let running = 0
    let most = 0
    const results = await inTurns([30, 10, 20, 5, 1], 2, async (ms) => {
      running++
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, ms))
      running--
      return ms * 2
    })
    expect(results).toEqual([60, 20, 40, 10, 2])
    expect(most).toBe(2)
  })
})

describe('addPhotos', () => {
  afterEach(() => {
    clearSession()
    vi.unstubAllGlobals()
  })

  it('sends twenty at a time, in order, and gives the album after the last', async () => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    const sent: string[][] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const { mediaIds } = JSON.parse(String(init.body)) as { mediaIds: string[] }
        sent.push(mediaIds)
        return new Response(JSON.stringify({ id: 'album', photoCount: sent.flat().length }))
      }),
    )
    const ids = Array.from({ length: 45 }, (_, n) => `m${n}`)
    const album = await addPhotos('album', ids)
    expect(sent.map((batch) => batch.length)).toEqual([20, 20, 5])
    expect(sent.flat()).toEqual(ids)
    expect(album.photoCount).toBe(45)
  })
})
