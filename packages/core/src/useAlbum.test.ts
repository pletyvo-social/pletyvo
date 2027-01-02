import { ApiError } from '@pletyvo/api-client/api'
import { uploadImage } from '@pletyvo/api-client/media'
import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import type { AlbumPhoto, AlbumView, Image } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from './test/askedServer'
import { useAlbum } from './useAlbum'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))
vi.mock('@pletyvo/api-client/media', () => ({ uploadImage: vi.fn() }))

const ALBUM = '/albums/a1'
const photo = (id: string, caption: string | null = null) =>
  ({ image: { id, altText: null } as Image, caption, addedAt: '2026-12-22T10:00:00.000Z' }) satisfies AlbumPhoto
const albumOf = (ids: string[], more: Partial<AlbumView> = {}) =>
  ({
    id: 'a1',
    title: 'Kiln day',
    description: null,
    photoCount: ids.length,
    photos: ids.map((id) => photo(id)),
    updatedAt: '2026-12-22T10:00:00.000Z',
    isOwner: true,
    ...more,
  }) as AlbumView

const file = (name: string, type = 'image/jpeg', size = 10) => {
  const made = new File(['x'], name, { type })
  Object.defineProperty(made, 'size', { value: size })
  return made
}
const lost = new ApiError(0, 'NETWORK_ERROR', 'No connection')

let root: Root
let album: ReturnType<typeof useAlbum>
/** The previews that show. */
let shown: string[]
/** Ends an upload, by the file's name. */
let up: Record<string, { done: (mediaId: string) => void; failed: (error: unknown) => void }>
/** Hands over the JPEG of a HEIC, by its name. */
let made: Record<string, (jpeg: File | null) => void>

const device = {
  isForeign: (one: File) => one.type === 'image/heic',
  toJpeg: (one: File) => new Promise<File | null>((resolve) => (made[one.name] = resolve)),
  show: (one: File) => {
    shown.push(one.name)
    return one.name
  },
  letGo: (url: string) => void shown.splice(shown.indexOf(url), 1),
}

const view = () => (album.loaded.status === 'ready' ? album.loaded.data : undefined)
const photos = () => view()?.photos.map(({ image }) => image.id)
const uploads = () => album.uploads.map((upload) => `${upload.file.name} ${upload.status}`)
const uploading = () => vi.mocked(uploadImage).mock.calls.map(([, one]) => one.name)
const pick = (...files: File[]) => act(async () => void album.pick(files))
const finish = (name: string) => act(async () => up[name].done(`of ${name}`))
const added = (...names: string[]) => `POST ${ALBUM}/photos ${JSON.stringify({ mediaIds: names.map((name) => `of ${name}`) })}`

async function open(now = albumOf([])) {
  act(() => root.render(createElement(() => ((album = useAlbum('a1', device)), null))))
  await server.answer(ALBUM, now)
  server.asked.length = 0
}

beforeEach(() => {
  signedIn({ accessToken: tokenFor('0193a1c2-7d4e-7000-8000-000000000009'), expiresIn: 900 })
  server = askedServer()
  shown = []
  up = {}
  made = {}
  vi.mocked(uploadImage)
    .mockReset()
    .mockImplementation((_, one) => new Promise((done, failed) => (up[one.name] = { done, failed })))
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  act(() => root.unmount())
  await act(async () => clearSession())
  vi.useRealTimers()
})

describe('adding photos', () => {
  it('uploads three at a time and puts them in once all are up, in the order they were picked', async () => {
    await open()
    await pick(file('1'), file('2'), file('3'), file('4'))
    expect(uploads()).toEqual(['1 uploading', '2 uploading', '3 uploading', '4 uploading'])
    expect(uploading()).toEqual(['1', '2', '3'])
    await finish('3')
    await finish('2')
    await finish('4')
    expect(server.asked).toEqual([])
    await finish('1')
    expect(server.asked).toEqual([added('1', '2', '3', '4')])
    await server.answer(`POST ${ALBUM}/photos`, albumOf(['of 1', 'of 2', 'of 3', 'of 4']))
    expect(photos()).toEqual(['of 1', 'of 2', 'of 3', 'of 4'])
    expect(uploads()).toEqual([])
    expect(shown).toEqual([])
  })

  it('puts in a later pick after the one before, however quick it is', async () => {
    await open()
    await pick(file('1'))
    await pick(file('2'))
    await finish('2')
    expect(server.asked).toEqual([])
    await finish('1')
    await server.answer(`POST ${ALBUM}/photos`, albumOf(['of 1']))
    expect(server.asked).toEqual([added('1'), added('2')])
  })

  it('keeps one that did not go up, with the reason, and tries it again', async () => {
    await open()
    await pick(file('1'), file('2'))
    await act(async () => up[1].failed(lost))
    await finish('2')
    expect(server.asked).toEqual([added('2')])
    await server.answer(`POST ${ALBUM}/photos`, albumOf(['of 2']))
    expect(uploads()).toEqual(['1 failed'])
    expect(album.notice).toBe('No connection')

    await act(async () => album.again(album.uploads[0]))
    expect(uploads()).toEqual(['1 uploading'])
    await finish('1')
    expect(server.asked.at(-1)).toBe(added('1'))
  })

  it('asks the album what did go in when adding fails; the rest is not uploaded twice', async () => {
    await open()
    await pick(file('1'), file('2'))
    await finish('1')
    await finish('2')
    await server.fail(`POST ${ALBUM}/photos`, lost)
    await server.answer(ALBUM, albumOf(['of 1']))
    expect(photos()).toEqual(['of 1'])
    expect(uploads()).toEqual(['2 failed'])
    expect(album.notice).toBe('No connection')

    await act(async () => album.again(album.uploads[0]))
    expect(uploading()).toEqual(['1', '2'])
    expect(server.asked.at(-1)).toBe(added('2'))
  })

  it('keeps all of them when the album can not be read either', async () => {
    await open()
    await pick(file('1'))
    await finish('1')
    await server.fail(`POST ${ALBUM}/photos`, lost)
    await server.fail(ALBUM, lost)
    expect(uploads()).toEqual(['1 failed'])
  })

  it('takes out one that failed', async () => {
    await open()
    await pick(file('1'))
    await act(async () => up[1].failed(lost))
    act(() => album.drop(album.uploads[0]))
    expect(uploads()).toEqual([])
    expect(shown).toEqual([])
  })

  it('says what can’t go in, and how many photos an album holds', async () => {
    await open(albumOf([], { photoCount: 199 }))
    expect(album.room).toBe(1)
    await pick(file('a.bmp', 'image/bmp'), file('big.jpg', 'image/jpeg', 11 * 1024 * 1024), file('1'), file('2'))
    expect(uploads()).toEqual(['1 uploading'])
    expect(album.room).toBe(0)
    expect(album.notice).toBe(
      '“a.bmp”: only JPG, PNG, WebP, GIF or HEIC. “big.jpg” is too big: up to 10 MB. An album holds up to 200 photos: the rest weren’t added.',
    )
  })

  it('makes HEICs JPEGs, five files at a time, and names one that can’t be read', async () => {
    await open()
    const heic = (name: string) => file(name, 'image/heic')
    await pick(heic('1.heic'), heic('2.heic'), file('3'), file('4'), file('5'), heic('6.heic'))
    expect(album.preparing).toBe(true)
    await act(async () => made['1.heic'](file('1.jpg')))
    expect(uploads()).toEqual([])
    await act(async () => made['2.heic'](null))
    expect(uploads()).toEqual(['1.jpg uploading', '3 uploading', '4 uploading', '5 uploading'])
    expect(album.preparing).toBe(true)
    await act(async () => made['6.heic'](file('6.jpg')))
    expect(uploads().at(-1)).toBe('6.jpg uploading')
    expect(album.preparing).toBe(false)
    expect(album.notice).toBe('“2.heic” couldn’t be opened as a picture.')
  })

  it('stops when the page goes: what waits doesn’t start, and nothing is put in', async () => {
    await open()
    await pick(file('1'), file('2'), file('3'), file('4'))
    act(() => root.unmount())
    expect(shown).toEqual([])
    await finish('1')
    await finish('2')
    await finish('3')
    expect(uploading()).toEqual(['1', '2', '3'])
    expect(server.asked).toEqual([])
    root = createRoot(document.createElement('div'))
  })

  it('stops when the person signs out', async () => {
    await open()
    await pick(file('1'), file('2'), file('3'), file('4'))
    await act(async () => clearSession())
    await finish('1')
    await finish('2')
    await finish('3')
    expect(uploading()).toEqual(['1', '2', '3'])
    expect(server.asked).not.toContainEqual(expect.stringMatching(/^POST/))
  })
})

describe('changing an album', () => {
  it('takes a photo out at once, then reads the album for its new cover', async () => {
    await open(albumOf(['1', '2', '3']))
    act(() => album.remove(view()!.photos[1]))
    expect(photos()).toEqual(['1', '3'])
    expect(view()?.photoCount).toBe(2)
    await act(async () => undefined)
    await server.answer(`DELETE ${ALBUM}/photos/2`, undefined)
    await server.answer(ALBUM, albumOf(['1', '3'], { coverChosen: true }))
    expect(view()?.coverChosen).toBe(true)
  })

  it('puts it back where it was when that fails, and says why', async () => {
    await open(albumOf(['1', '2', '3']))
    act(() => album.remove(view()!.photos[1]))
    await act(async () => undefined)
    await server.fail(`DELETE ${ALBUM}/photos/2`, lost)
    expect(photos()).toEqual(['1', '2', '3'])
    expect(view()?.photoCount).toBe(3)
    expect(album.notice).toBe('No connection')
    expect(server.asked).toEqual([`DELETE ${ALBUM}/photos/2`])
  })

  it('makes a photo the cover', async () => {
    await open(albumOf(['1', '2']))
    await act(async () => album.makeCover(view()!.photos[1]))
    expect(server.asked).toEqual([`PATCH ${ALBUM} {"coverMediaId":"2"}`])
    await server.answer(`PATCH ${ALBUM}`, albumOf(['1', '2'], { coverChosen: true }))
    expect(view()?.coverChosen).toBe(true)
  })

  it('writes under a photo, and hands the reason on when it can’t', async () => {
    await open(albumOf(['1']))
    let outcome: unknown = 'open'
    act(() => void album.caption(view()!.photos[0], ' Warm ').then(() => (outcome = 'saved')))
    await act(async () => undefined)
    expect(server.asked).toEqual([`PATCH ${ALBUM}/photos/1 {"caption":"Warm"}`])
    await server.answer(`PATCH ${ALBUM}/photos/1`, albumOf([], { photos: [photo('1', 'Warm')] }))
    expect(outcome).toBe('saved')
    expect(view()?.photos[0].caption).toBe('Warm')

    act(() => void album.caption(view()!.photos[0], '').catch((error: unknown) => (outcome = error)))
    await act(async () => undefined)
    await server.fail(`PATCH ${ALBUM}/photos/1`, lost)
    expect(outcome).toBe(lost)
    expect(album.notice).toBe('')
  })

  it('makes changes one at a time, and reads the album again after them', async () => {
    await open(albumOf(['1', '2']))
    await act(async () => album.makeCover(view()!.photos[1]))
    act(() => album.remove(view()!.photos[0]))
    act(() => void album.refreshOrThrow())
    await act(async () => undefined)
    expect(server.asked).toEqual([`PATCH ${ALBUM} {"coverMediaId":"2"}`])
    await server.fail(`PATCH ${ALBUM}`, lost)
    expect(server.asked.slice(1)).toEqual([`DELETE ${ALBUM}/photos/1`])
    await server.answer(`DELETE ${ALBUM}/photos/1`, undefined)
    await server.answer(ALBUM, albumOf(['2']))
    expect(server.asked.slice(2)).toEqual([`GET ${ALBUM}`, `GET ${ALBUM}`])
  })

  it('takes only the words from an answer to its form: photos added meanwhile are newer', async () => {
    await open(albumOf(['1', '2']))
    act(() => album.edited(albumOf(['1'], { title: 'Kiln', description: 'Two days', updatedAt: '2026-12-23T10:00:00.000Z' })))
    expect(view()).toMatchObject({ title: 'Kiln', description: 'Two days', updatedAt: '2026-12-23T10:00:00.000Z', photoCount: 2 })
    act(() => album.edited(albumOf([], { title: 'Kiln!', updatedAt: '2026-12-21T10:00:00.000Z' })))
    expect(view()).toMatchObject({ title: 'Kiln!', updatedAt: '2026-12-23T10:00:00.000Z' })
  })
})

it('says something for eight seconds, or until it is closed', async () => {
  await open()
  vi.useFakeTimers()
  await pick(file('a.bmp', 'image/bmp'))
  expect(album.notice).not.toBe('')
  act(() => void vi.advanceTimersByTime(7900))
  expect(album.notice).not.toBe('')
  act(() => void vi.advanceTimersByTime(200))
  expect(album.notice).toBe('')
  await pick(file('a.bmp', 'image/bmp'))
  act(() => album.quiet())
  expect(album.notice).toBe('')
})
