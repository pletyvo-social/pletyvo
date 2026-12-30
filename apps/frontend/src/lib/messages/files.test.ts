import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { type AttachmentRef, decryptFile, fromBase64Url, MAX_FILE_BYTES } from '@pletyvo/e2ee'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sentFiles } from '../../test/upload'
import {
  baseType,
  isInlineImage,
  isRound,
  pickProblem,
  previewed,
  previewOf,
  previewType,
  roundType,
  sealAndUpload,
  shownType,
  videoInfo,
  videoType,
} from './files'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pickProblem', () => {
  it('refuses more than 10 files, or one over 25 MiB, before anything is encrypted', () => {
    expect(pickProblem([{ size: 1 }])).toBeNull()
    expect(pickProblem(Array.from({ length: 11 }, () => ({ size: 1 })))).toBe('tooMany')
    expect(pickProblem([{ size: MAX_FILE_BYTES + 1 }])).toBe('tooLarge')
  })
})

describe('previewed', () => {
  it('gives pictures a preview while the message keeps within 10 files', () => {
    const picture = { type: 'image/jpeg' }
    const text = { type: 'text/plain' }
    expect(previewed([picture, text, { type: 'image/svg+xml' }])).toEqual([true, false, false])
    expect(previewed(Array.from({ length: 6 }, () => picture))).toEqual([true, true, true, true, false, false])
  })
})

describe('sealAndUpload', () => {
  const plain = new TextEncoder().encode('слайди з конференції')
  const start = (options: Parameters<typeof sealAndUpload>[3] = {}) => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    return { files: sentFiles(), answered: sealAndUpload('/conversations/c1', new Blob([plain]), { name: 'slides.pdf', type: 'application/pdf' }, options) }
  }
  afterEach(() => clearSession())

  it('uploads only what the key in the ref opens, and says how much went', async () => {
    const onProgress = vi.fn()
    const { files, answered } = start({ onProgress })
    await vi.waitFor(() => expect(files).toHaveLength(1))
    expect(files[0].url).toBe('/api/v1/conversations/c1/attachments')
    const sealed = (files[0].body as FormData).get('file') as File
    files[0].went(10, 40)
    files[0].went(sealed.size / 2)
    // With what the form adds around the file, more goes than the file has.
    files[0].went(sealed.size + 200)
    expect(onProgress.mock.calls).toEqual([[0.25], [0.5], [1]])
    files[0].answer(201, { id: 'a1', ref: 'r1', size: sealed.size })

    const { id, ref } = await answered
    expect([id, { ...ref, key: '' }]).toEqual(['a1', { id: 'r1', key: '', name: 'slides.pdf', type: 'application/pdf', size: plain.length }])
    expect([...(await decryptFile(fromBase64Url(ref.key), new Uint8Array(await sealed.arrayBuffer())))]).toEqual([...plain])
  })

  it('stops when told to', async () => {
    const stop = new AbortController()
    const { files, answered } = start({ signal: stop.signal })
    await vi.waitFor(() => expect(files).toHaveLength(1))
    stop.abort()
    await expect(answered).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('previews', () => {
  const ref = (type: string): AttachmentRef => ({ id: 'x', key: 'k', name: 'photo.jpg', type, size: 1 })

  it('names the picture a preview shows in its media type', () => {
    const of = '01a27fb1-23aa-75e6-aef0-67ec7584b508'
    expect(previewOf(ref(previewType(of)))).toBe(of)
    expect(isInlineImage(ref(previewType(of)))).toBe(true)
    expect(previewOf(ref('image/jpeg'))).toBeNull()
    expect(previewOf(ref('text/plain; charset=utf-8'))).toBeNull()
  })

  it('reads a media type without its parameters', () => {
    expect(baseType(' Image/PNG ; x=1')).toBe('image/png')
    expect(isInlineImage(ref('image/svg+xml'))).toBe(false)
  })
})

describe('videos', () => {
  const ref = (type: string): AttachmentRef => ({ id: 'x', key: 'k', name: 'video.mp4', type, size: 1 })
  const info = { width: 1280, height: 720, seconds: 8.4, round: false }

  it('names its size and length, and that it is round, in its media type', () => {
    expect(videoInfo(ref(videoType('video/mp4', info)))).toEqual({ ...info, seconds: 8 })
    expect(videoInfo(ref(videoType('video/mp4', { ...info, round: true })))).toEqual({ ...info, seconds: 8, round: true })
    expect(isRound(roundType('video/webm'))).toBe(true)
    expect(baseType(videoType('video/mp4', info))).toBe('video/mp4')
  })

  it('is a file to download without them, or with what makes no sense', () => {
    for (const type of ['video/mp4', 'video/mp4; pletyvo-size=0x720; pletyvo-seconds=3', 'video/mp4; pletyvo-size=1280x720', 'video/x-matroska; pletyvo-size=1x1; pletyvo-seconds=1', 'text/html; pletyvo-size=1x1; pletyvo-seconds=1']) {
      expect(videoInfo(ref(type))).toBeNull()
      expect(shownType(ref(type))).toBe('application/octet-stream')
    }
  })

  it('has a preview, as pictures do, and is shown as a video', () => {
    const type = videoType('video/mp4', info)
    expect(previewed([{ type }, { type: 'video/mp4' }])).toEqual([true, false])
    expect(shownType(ref(type))).toBe('video/mp4')
  })
})
