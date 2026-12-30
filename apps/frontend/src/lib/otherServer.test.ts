import { api, upload } from '@pletyvo/api-client/api'
import { platform, setPlatform } from '@pletyvo/api-client/platform'
import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { uploadToStorage } from '@pletyvo/api-client/uploads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sentFiles } from '../test/upload'
import { loadInstance } from './instance'
import { startLiveNotifications } from './liveNotifications'
import { stickerImage } from './stickers'

/*
 * The phone app talks to the server the person picked, by its address; a
 * page only to the one it came from.
 */
const browser = platform()
let server = 'https://a.example'

beforeEach(() => {
  server = 'https://a.example'
  setPlatform({ ...browser, server: () => server })
  signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
})
afterEach(() => {
  clearSession()
  setPlatform(browser)
  vi.unstubAllGlobals()
})

/** Answers everything with `body`; gives the addresses asked. */
function answering(body: (url: string) => unknown) {
  const asked: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url)
      return new Response(JSON.stringify(body(url)))
    }),
  )
  return asked
}

describe('a server at an address of its own', () => {
  it('is where everything is asked for', async () => {
    const asked = answering(() => ({ items: [] }))
    await api('/groups/mine')
    const stop = startLiveNotifications()
    await vi.waitFor(() => expect(asked).toContain('https://a.example/api/v1/notifications/stream'))
    stop()
    expect(asked.filter((url) => !url.startsWith('https://a.example/api/v1/'))).toEqual([])
  })

  it('is where files go, also to the storage it keeps itself', async () => {
    const files = sentFiles()
    answering(() => ({ path: 'uploads/1', url: 'https://a.example/api/v1/uploads/file?token=t', headers: {} }))
    void upload('/media', new FormData()).catch(() => undefined)
    void uploadToStorage(new File(['x'], 'x.jpg', { type: 'image/jpeg' }), { onProgress: () => undefined, signal: new AbortController().signal }).catch(() => undefined)
    await vi.waitFor(() => expect(files.map((file) => file.url).sort()).toEqual(['https://a.example/api/v1/media', 'https://a.example/api/v1/uploads/file?token=t']))
  })

  it('has the pictures of its own stickers', () => {
    const id = '0193a1c2-7d4e-7000-8000-000000000001'
    expect(stickerImage(id)).toBe(`https://a.example/api/v1/stickers/${id}/image`)
    expect(stickerImage(id, 'https://b.example/users/taras')).toBe(`https://b.example/api/v1/stickers/${id}/image`)
  })

  it("does not show what another server answered", async () => {
    const asked = answering((url) => ({ name: new URL(url).host, domain: new URL(url).host, rules: [] }))
    expect((await loadInstance()).name).toBe('a.example')
    server = 'https://b.example'
    expect((await loadInstance()).name).toBe('b.example')
    server = 'https://a.example'
    expect((await loadInstance()).name).toBe('a.example')
    expect(asked).toHaveLength(2)
  })
})
