import { Platform } from 'react-native'
import { upload } from './uploads'

/** One request, and the server's part in it. */
class FakeRequest {
  static last: FakeRequest
  upload: { onprogress?: (event: { loaded: number; total: number; lengthComputable: boolean }) => void } = {}
  onload?: () => void
  onerror?: () => void
  onabort?: () => void
  status = 0
  responseText = ''
  sent: unknown[] = []
  open = (...asked: unknown[]) => void this.sent.push(...asked)
  headers: Record<string, string> = {}
  setRequestHeader = (name: string, value: string) => void (this.headers[name.toLowerCase()] = value)
  send = (body: unknown) => {
    this.sent.push(body)
    FakeRequest.last = this
  }
  abort = () => this.onabort?.()
  answer(status: number, text = '') {
    Object.assign(this, { status, responseText: text })
    this.onload?.()
  }
}

const real = globalThis.XMLHttpRequest
beforeAll(() => void (globalThis.XMLHttpRequest = FakeRequest as never))
afterAll(() => void (globalThis.XMLHttpRequest = real))

const body = { uri: 'file:///photo.jpg', type: 'image/webp' } as unknown as Blob
const start = (extra: object = {}) =>
  upload({ method: 'PUT', url: 'https://storage.example/1', headers: { 'Content-Type': 'image/jpeg' }, body, ...extra })

test('sends the file, says how much went, and gives the answer whatever it is', async () => {
  const onProgress = jest.fn()
  const answered = start({ onProgress })
  const { last } = FakeRequest
  expect(last.sent).toEqual(['PUT', 'https://storage.example/1', body])
  expect(last.headers).toEqual({ 'content-type': 'image/jpeg' })
  last.upload.onprogress?.({ loaded: 2, total: 5, lengthComputable: true })
  last.upload.onprogress?.({ loaded: 3, total: 0, lengthComputable: false })
  expect(onProgress.mock.calls).toEqual([
    [2, 5],
    [3, undefined],
  ])
  last.answer(413, '{"errorCode":"TOO_LARGE"}')
  const answer = await answered
  expect(answer.status).toBe(413)
  expect(await answer.json()).toEqual({ errorCode: 'TOO_LARGE' })
})

test('names the type of a file that goes alone, as a browser does: Android sends none without', () => {
  void start({ headers: { 'X-Asked': 'yes' } })
  expect(FakeRequest.last.headers).toEqual({ 'x-asked': 'yes', 'content-type': 'image/webp' })
  void start({ headers: {}, body: { uri: 'file:///notes', type: '' } })
  expect(FakeRequest.last.headers).toEqual({ 'content-type': 'application/octet-stream' })
})

test('leaves the type of a form to the phone, which knows its boundary', () => {
  void start({ method: 'POST', headers: {}, body: new FormData() })
  expect(FakeRequest.last.headers).toEqual({})
})

test('halves what Android says: it counts each byte twice', () => {
  const os = jest.replaceProperty(Platform, 'OS', 'android')
  const onProgress = jest.fn()
  void start({ onProgress })
  FakeRequest.last.upload.onprogress?.({ loaded: 8, total: 5, lengthComputable: true })
  expect(onProgress).toHaveBeenLastCalledWith(4, 5)
  os.restore()
})

test('takes an answer with nothing in it', async () => {
  const answered = start()
  FakeRequest.last.answer(204)
  expect((await answered).status).toBe(204)
})

test('fails as fetch does when the network is lost', async () => {
  const answered = start()
  FakeRequest.last.onerror?.()
  await expect(answered).rejects.toBeInstanceOf(TypeError)
})

test('stops when told to, also before it began', async () => {
  const stop = new AbortController()
  const answered = start({ signal: stop.signal })
  stop.abort()
  await expect(answered).rejects.toMatchObject({ name: 'AbortError' })
  await expect(start({ signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
})
