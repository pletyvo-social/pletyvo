import { type AttachmentRef, decryptFile, MAX_FILE_BYTES, toBase64Url } from '@pletyvo/e2ee'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachmentLink } from './api'
import { baseType, downloadAttachment, encryptBlob, isInlineImage, pickProblem, previewed, previewOf, previewType } from './files'

vi.mock('./api', () => ({ attachmentLink: vi.fn() }))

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

describe('files', () => {
  it('encrypts on the device, and decrypts what the link serves with the key from the message', async () => {
    const plain = new TextEncoder().encode('слайди з конференції')
    const { key, sealed } = await encryptBlob(new Blob([plain]))
    const bytes = new Uint8Array(await sealed.arrayBuffer())
    expect(bytes.length).toBeGreaterThan(plain.length)
    expect(new TextDecoder().decode(bytes)).not.toContain('слайди')
    expect([...(await decryptFile(key, bytes))]).toEqual([...plain])

    vi.mocked(attachmentLink).mockResolvedValue({ url: 'https://media.example/e2ee/x', size: bytes.length })
    const fetch = vi.fn(async () => new Response(bytes))
    vi.stubGlobal('fetch', fetch)
    const ref = { id: 'r1', key: toBase64Url(key), name: 'a.html', type: 'text/html', size: plain.length }
    const blob = await downloadAttachment('c1', { id: 'a1', ref: 'r1', size: bytes.length }, ref)
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([...plain])
    // Never served as a type the browser would run.
    expect(blob.type).toBe('application/octet-stream')
    expect(fetch).toHaveBeenCalledWith('https://media.example/e2ee/x', expect.objectContaining({ credentials: 'omit' }))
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
