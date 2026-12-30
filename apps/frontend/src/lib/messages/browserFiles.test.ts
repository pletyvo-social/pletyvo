import { attachmentLink } from '@pletyvo/core/messages/api'
import { decryptFile, toBase64Url } from '@pletyvo/e2ee'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadAttachment, encryptBlob } from './browserFiles'

vi.mock('@pletyvo/core/messages/api', () => ({ attachmentLink: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('browser files', () => {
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
