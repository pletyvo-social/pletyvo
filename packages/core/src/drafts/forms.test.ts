import { ApiError } from '@pletyvo/api-client/api'
import { uploadImage } from '@pletyvo/api-client/media'
import { uploadToStorage } from '@pletyvo/api-client/uploads'
import type { Sticker } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from '../test/askedServer'
import { type CommentForm, commentForm, useCommentForm } from './commentForm'
import type { DraftDevice } from './draftFiles'
import { type PostForm, postForm, usePostForm } from './postForm'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))
vi.mock('@pletyvo/api-client/uploads', async (original) => ({ ...(await original<object>()), uploadToStorage: vi.fn() }))
vi.mock('@pletyvo/api-client/media', async (original) => ({ ...(await original<object>()), uploadImage: vi.fn() }))
vi.mock('../instance', () => ({ loadInstance: () => Promise.reject(new Error('silent')) }))

/** Reads a picture once `read` is called; until then it is being read. */
function slowDevice() {
  let read: () => void = () => undefined
  const device: DraftDevice = {
    isForeign: () => false,
    toJpeg: async () => null,
    show: () => 'here:1',
    letGo: () => undefined,
    pictureSize: () => new Promise((resolve) => (read = () => resolve({ width: 800, height: 600 }))),
    videoSize: async () => null,
  }
  return { device, read: () => act(async () => read()) }
}

const photo = () => new File(['x'], 'photo.jpg', { type: 'image/jpeg' })
const sticker = { id: 's1', packId: 'p1', url: '', smallUrl: '', caption: null } as Sticker

let root: Root
/** Shows the form with `use`, and answers with it as it is at the moment. */
function drawn<F, S>(form: F, use: (form: F) => S): () => S {
  let state: S
  const Probe = () => {
    state = use(form)
    return null
  }
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Probe)))
  return () => state
}

beforeEach(() => {
  server = askedServer()
  vi.mocked(uploadToStorage).mockReset().mockResolvedValue('to_process/a/1.jpg')
  vi.mocked(uploadImage).mockReset().mockResolvedValue('m1')
})
afterEach(() => act(() => root.unmount()))

describe('a new post', () => {
  const start = (device = slowDevice().device) => {
    const form: PostForm = postForm(device)
    form.files.open()
    return drawn(form, () => ({ ...usePostForm(form), begun: form.begun() }))
  }

  it('goes with words: trimmed, to the audience chosen; then the form is as it was at first', async () => {
    const form = start()
    expect(form()).toMatchObject({ canSubmit: false, begun: false, visibility: 'public' })
    act(() => form().write('  Hello  '))
    expect(form()).toMatchObject({ canSubmit: true, begun: true })
    act(() => form().setVisibility('followers'))
    const publish = vi.fn(async () => undefined)
    let sent: boolean | undefined
    await act(async () => void (sent = await form().submit(publish)))
    expect(publish.mock.calls).toEqual([[{ text: 'Hello', visibility: 'followers', images: [] }]])
    expect(sent).toBe(true)
    expect(form()).toMatchObject({ text: '', visibility: 'public', busy: false, begun: false })
  })

  it('goes with photos once they are read and uploaded', async () => {
    const { device, read } = slowDevice()
    const form = start(device)
    let uploaded: (path: string) => void = () => undefined
    vi.mocked(uploadToStorage).mockReturnValue(new Promise((resolve) => (uploaded = resolve)))
    act(() => void form().files.add([photo()]))
    expect(form()).toMatchObject({ canSubmit: false, begun: true })
    await read()
    expect(form()).toMatchObject({ canSubmit: false, files: { uploading: true } })
    await act(async () => uploaded('to_process/a/1.jpg'))
    const publish = vi.fn(async () => undefined)
    await act(async () => void form().submit(publish))
    expect(publish).toHaveBeenCalledWith({
      text: '',
      visibility: 'public',
      images: [expect.objectContaining({ altText: '', upload: { part: 1, path: 'to_process/a/1.jpg' } })],
    })
    expect(form().files.images).toEqual([])
  })

  it('goes with a sticker, which photos can not join', async () => {
    const form = start()
    act(() => form().setSticker(sticker))
    await act(async () => form().files.add([photo()]))
    expect(form()).toMatchObject({ canSubmit: true, files: { images: [], reading: false } })
    const publish = vi.fn(async () => undefined)
    await act(async () => void form().submit(publish))
    expect(publish).toHaveBeenCalledWith({ stickerId: 's1', text: '', visibility: 'public', images: [] })
    expect(form().sticker).toBeNull()
  })

  it('stays when it could not be posted, and says why', async () => {
    const form = start()
    act(() => form().write('Hello'))
    let sent: boolean | undefined
    await act(async () => void (sent = await form().submit(() => Promise.reject(new ApiError(409, 'WALL_CLOSED', 'The wall is closed')))))
    expect(sent).toBe(false)
    expect(form()).toMatchObject({ text: 'Hello', error: 'The wall is closed', busy: false, canSubmit: true })
  })

  it('counts from nine tenths of what fits, and does not go when it is longer', () => {
    const form = start()
    act(() => form().write('ї'.repeat(4499)))
    expect(form()).toMatchObject({ counting: false, left: 501 })
    act(() => form().write('😀'.repeat(4500)))
    expect(form()).toMatchObject({ counting: true, left: 500, canSubmit: true })
    act(() => form().write('ї'.repeat(5001)))
    expect(form()).toMatchObject({ left: -1, canSubmit: false })
  })

  it('goes once, however often it is pressed', async () => {
    const form = start()
    act(() => form().write('Hello'))
    let done: () => void = () => undefined
    const publish = vi.fn(() => new Promise<void>((resolve) => (done = resolve)))
    act(() => void form().submit(publish))
    act(() => void form().submit(publish))
    expect(form().busy).toBe(true)
    await act(async () => done())
    expect(publish).toHaveBeenCalledTimes(1)
  })
})

describe('a new comment', () => {
  const start = (device = slowDevice().device) => {
    const form: CommentForm = commentForm('post-1', device)
    form.files.open()
    return drawn(form, () => ({ ...useCommentForm(form), begun: form.begun() }))
  }
  const sentFields = () => server.asked.map((request) => JSON.parse(request.slice(request.indexOf('{'))) as Record<string, unknown>)

  it('goes with words and photos, as whom and as an answer to what is said; then the form is empty', async () => {
    const { device, read } = slowDevice()
    const form = start(device)
    act(() => form().write('Look'))
    expect(form()).toMatchObject({ canSend: true, begun: true })
    act(() => void form().files.add([photo()]))
    expect(form().canSend).toBe(false)
    await read()
    let came: unknown
    await act(async () => void form().send({ as: 'persona-1', replyTo: 'c0' }).then((comment) => (came = comment)))
    expect(form().busy).toBe(true)
    expect(sentFields()).toEqual([expect.objectContaining({ content: 'Look', mediaIds: ['m1'], as: 'persona-1', replyTo: 'c0' })])
    await server.answer('POST /posts/post-1/comments', { id: 'c1' })
    expect(came).toEqual({ id: 'c1' })
    expect(form()).toMatchObject({ text: '', busy: false, begun: false, files: { images: [] } })
  })

  it('sends a sticker at once, alone: the words stay', async () => {
    const form = start()
    act(() => form().write('Not yet'))
    await act(async () => void form().send({ stickerId: 's1' }))
    expect(sentFields()).toEqual([expect.objectContaining({ content: '', mediaIds: [], stickerId: 's1' })])
    await server.answer('POST /posts/post-1/comments', { id: 'c1' })
    expect(form()).toMatchObject({ text: 'Not yet', busy: false })
  })

  it('stays when it could not be sent, and says why', async () => {
    const form = start()
    act(() => form().write('Hello'))
    let came: unknown
    await act(async () => void form().send().then((comment) => (came = comment)))
    await server.fail('POST /posts/post-1/comments', new ApiError(403, 'CLOSED', 'Closed'))
    expect(came).toBeNull()
    expect(form()).toMatchObject({ text: 'Hello', busy: false, error: 'Couldn\'t send the comment: Closed Your text is kept.' })
    // The next try begins without the old words.
    await act(async () => void form().send())
    expect(form().error).toBe('')
  })

  it('counts when 200 are left, and does not go when it is longer, or empty', async () => {
    const form = start()
    act(() => form().write('   '))
    expect(form()).toMatchObject({ canSend: false, begun: false })
    act(() => form().write('a'.repeat(1799)))
    expect(form()).toMatchObject({ counting: false, left: 201 })
    act(() => form().write('a'.repeat(1800)))
    expect(form().counting).toBe(true)
    act(() => form().write('a'.repeat(2001)))
    expect(form()).toMatchObject({ left: -1, canSend: false })
    await act(async () => void form().send())
    expect(server.asked).toEqual([])
  })

  it('says what was refused of the photos, apart from why it could not be sent', async () => {
    const form = start()
    await act(async () => form().files.add([new File(['x'], 'notes.txt', { type: 'text/plain' })]))
    expect(form()).toMatchObject({ problem: '“notes.txt”: only JPG, PNG, WebP, GIF or HEIC.', error: '' })
  })
})
