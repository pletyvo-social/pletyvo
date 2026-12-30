import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import type { AlbumList } from '@pletyvo/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addPhotos, atMost, photosPath, photoTotals, pickPhotos, SLOW_DOWN, uploadAlbumPhoto } from './albums'

const file = (name: string, type = 'image/jpeg', size = 1000) => new File([new Uint8Array(size)], name, { type })

describe('photosPath', () => {
  it('is /me/photos for the user, else under the person', () => {
    expect(photosPath(undefined)).toBe('/me/photos')
    expect(photosPath('olena')).toBe('/u/olena/photos')
  })

  it('keeps the address of a person of another server readable', () => {
    expect(photosPath('@olena@b.example')).toBe('/u/@olena@b.example/photos')
    expect(photosPath('@bob@b.localhost:3102')).toBe('/u/@bob@b.localhost:3102/photos')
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

describe('atMost', () => {
  it('runs a few at a time, whenever they are given, and goes on after one fails', async () => {
    let running = 0
    let most = 0
    const queue = atMost(2)
    const run = (ms: number) => queue(async () => {
      running++
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, ms))
      running--
      if (ms === 10) throw new Error('No luck')
      return ms * 2
    })
    const first = Promise.allSettled([30, 10, 20].map(run))
    const later = Promise.all([5, 1].map(run))
    expect((await first).map((r) => (r.status === 'fulfilled' ? r.value : null))).toEqual([60, null, 40])
    expect(await later).toEqual([10, 2])
    expect(most).toBe(2)
  })
})

describe('addPhotos', () => {
  afterEach(() => {
    clearSession()
    vi.unstubAllGlobals()
  })

  it('sends twenty at a time, in order, and tells each that went in', async () => {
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
    const added: [number, number][] = []
    await addPhotos('album', ids, (album, chunk) => added.push([album.photoCount, chunk.length]))
    expect(sent.map((batch) => batch.length)).toEqual([20, 20, 5])
    expect(sent.flat()).toEqual(ids)
    expect(added).toEqual([
      [20, 20],
      [40, 20],
      [45, 5],
    ])
  })

  it('tells the requests that went in before one failed', async () => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        ++calls === 1
          ? new Response(JSON.stringify({ id: 'album', photoCount: 20 }))
          : new Response(JSON.stringify({ statusCode: 500, errorCode: 'INTERNAL', message: 'Down' }), { status: 500 }),
      ),
    )
    const added: string[][] = []
    const ids = Array.from({ length: 25 }, (_, n) => `m${n}`)
    await expect(addPhotos('album', ids, (_album, chunk) => added.push(chunk))).rejects.toThrow('Down')
    expect(added).toEqual([ids.slice(0, 20)])
  })
})

describe('uploadAlbumPhoto', () => {
  afterEach(() => {
    clearSession()
    vi.unstubAllGlobals()
  })

  const busy = () =>
    new Response(JSON.stringify({ statusCode: 429, errorCode: 'TOO_MANY_REQUESTS', message: 'Slow down' }), {
      status: 429,
    })

  it('waits and tries again while the server takes no more uploads', async () => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => (++calls < 3 ? busy() : new Response(JSON.stringify({ id: 'media-1' }), { status: 201 }))),
    )
    const waits: number[] = []
    const id = await uploadAlbumPhoto(file('a.jpg'), () => false, async (ms) => void waits.push(ms))
    expect(id).toBe('media-1')
    expect(waits).toEqual([SLOW_DOWN.waitMs, SLOW_DOWN.waitMs])
  })

  it('gives up after a few tries, or at once when stopped', async () => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    vi.stubGlobal('fetch', vi.fn(async () => busy()))
    const waits: number[] = []
    await expect(uploadAlbumPhoto(file('a.jpg'), () => false, async (ms) => void waits.push(ms))).rejects.toThrow(
      'Slow down',
    )
    expect(waits).toHaveLength(SLOW_DOWN.tries - 1)
    await expect(uploadAlbumPhoto(file('a.jpg'), () => true, async () => {})).rejects.toThrow('Slow down')
  })
})
