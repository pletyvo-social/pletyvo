import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tokenFor } from '../test/session'
import { sentFiles } from '../test/upload'
import { upload } from './api'
import { clearSession, signedIn } from './session'
import { uploadToStorage } from './uploads'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

/** A server that answers by path; gives what it was asked for. */
function server(answers: Record<string, () => Response>) {
  const asked: { path: string; body: unknown }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      asked.push({ path: url, body: init.body && JSON.parse(init.body as string) })
      return answers[url.replace('/api/v1', '')]()
    }),
  )
  return asked
}

beforeEach(() => signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 }))
afterEach(() => {
  clearSession()
  vi.unstubAllGlobals()
})

describe('upload', () => {
  const form = new FormData()

  it('posts the form as the person, in their language, and says how much went', async () => {
    const files = sentFiles()
    const onProgress = vi.fn()
    const answered = upload<{ id: string }>('/media', form, { onProgress })
    await vi.waitFor(() => expect(files).toHaveLength(1))
    const [file] = files
    expect([file.method, file.url, file.body]).toEqual(['POST', '/api/v1/media', form])
    expect(file.headers).toEqual({ Authorization: `Bearer ${tokenFor('olena')}`, Accept: 'application/json', 'Accept-Language': 'en' })
    file.went(2, 8)
    file.went(5)
    expect(onProgress.mock.calls).toEqual([[2, 8], [5, undefined]])
    file.answer(201, { id: 'm1' })
    await expect(answered).resolves.toEqual({ id: 'm1' })
  })

  it('is sent once more with a fresh token when the token is refused', async () => {
    const files = sentFiles()
    server({ '/auth/refresh': () => json({ accessToken: tokenFor('olena'), expiresIn: 900 }) })
    const answered = upload('/media', form)
    await vi.waitFor(() => expect(files).toHaveLength(1))
    files[0].answer(401, { errorCode: 'UNAUTHORIZED', message: 'Sign in.' })
    await vi.waitFor(() => expect(files).toHaveLength(2))
    files[1].answer(204)
    await expect(answered).resolves.toBeUndefined()
  })

  it('says why it failed: refused, or the server out of reach', async () => {
    const files = sentFiles()
    const refused = upload('/media', form)
    await vi.waitFor(() => expect(files).toHaveLength(1))
    files[0].answer(413, { errorCode: 'FILE_TOO_LARGE', message: 'Too large.' })
    await expect(refused).rejects.toMatchObject({ status: 413, code: 'FILE_TOO_LARGE', message: 'Too large.' })

    const lost = upload('/media', form)
    await vi.waitFor(() => expect(files).toHaveLength(2))
    files[1].fail()
    await expect(lost).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' })
  })

  it('stops when told to, also before it began', async () => {
    const files = sentFiles()
    const stop = new AbortController()
    const stopped = upload('/media', form, { signal: stop.signal })
    await vi.waitFor(() => expect(files).toHaveLength(1))
    stop.abort()
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' })
    await expect(upload('/media', form, { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(files).toHaveLength(1)
  })
})

describe('uploadToStorage', () => {
  const photo = new File(['photo'], 'sea.jpg', { type: 'image/jpeg' })
  const link = { path: 'uploads/1', url: 'https://storage.example/uploads/1?signature=x', headers: { 'Content-Type': 'image/jpeg' } }
  const start = (at: object = {}, signal = new AbortController().signal) => {
    const files = sentFiles()
    const asked = server({ '/uploads': () => json({ ...link, ...at }) })
    const onProgress = vi.fn()
    return { files, asked, onProgress, answered: uploadToStorage(photo, { onProgress, signal }) }
  }

  it('asks for a link and puts the file there, with the headers of the link', async () => {
    const { files, asked, onProgress, answered } = start()
    await vi.waitFor(() => expect(files).toHaveLength(1))
    expect(asked).toEqual([{ path: '/api/v1/uploads', body: { type: 'image/jpeg', size: 5 } }])
    expect([files[0].method, files[0].url, files[0].body, files[0].headers]).toEqual(['PUT', link.url, photo, link.headers])
    files[0].went(1, 5)
    files[0].went(2)
    expect(onProgress.mock.calls).toEqual([[0.2], [0]])
    files[0].answer(200)
    await expect(answered).resolves.toBe('uploads/1')
  })

  it("sends it to this app's own address when the server keeps files itself", async () => {
    const { files, answered } = start({ url: 'https://a.example/api/v1/uploads/file?token=t' })
    await vi.waitFor(() => expect(files).toHaveLength(1))
    expect(files[0].url).toBe('/api/v1/uploads/file?token=t')
    files[0].answer(204)
    await expect(answered).resolves.toBe('uploads/1')
  })

  it('names the file that failed, refused or out of reach', async () => {
    const refused = start()
    await vi.waitFor(() => expect(refused.files).toHaveLength(1))
    refused.files[0].answer(403)
    await expect(refused.answered).rejects.toMatchObject({ status: 403, code: 'UPLOAD_FAILED', message: expect.stringContaining('sea.jpg') as string })

    const lost = start()
    await vi.waitFor(() => expect(lost.files).toHaveLength(1))
    lost.files[0].fail()
    await expect(lost.answered).rejects.toMatchObject({ status: 0, code: 'UPLOAD_FAILED' })
  })

  it('stops when told to, also while it waits for the link', async () => {
    const stop = new AbortController()
    const running = start({}, stop.signal)
    await vi.waitFor(() => expect(running.files).toHaveLength(1))
    stop.abort()
    await expect(running.answered).rejects.toMatchObject({ name: 'AbortError' })

    const waiting = start({}, stop.signal)
    await expect(waiting.answered).rejects.toMatchObject({ name: 'AbortError' })
    expect(waiting.files).toHaveLength(0)
  })
})
