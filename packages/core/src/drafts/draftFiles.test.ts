import { ApiError } from '@pletyvo/api-client/api'
import { uploadToStorage } from '@pletyvo/api-client/uploads'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type DraftDevice, type DraftFiles, draftFiles, useDraftFiles } from './draftFiles'

vi.mock('../instance', () => ({ loadInstance: () => Promise.resolve({ video: { maxBytes: 1000, maxSeconds: 60 } }) }))
vi.mock('@pletyvo/api-client/uploads', async (original) => ({ ...(await original<object>()), uploadToStorage: vi.fn() }))

const photo = (name = 'photo.jpg', type = 'image/jpeg', size = 3) => {
  const file = new File([], name, { type })
  Object.defineProperty(file, 'size', { value: size })
  return file
}
const video = (name = 'clip.mp4', size = 10) => photo(name, 'video/mp4', size)

/** A device that reads every file at once. A test that waits for one says so with `held`. */
function device(more: Partial<DraftDevice> = {}): DraftDevice & { shown: Set<string> } {
  const shown = new Set<string>()
  let last = 0
  return {
    shown,
    isForeign: (file: File) => file.type === 'image/heic',
    toJpeg: async (file: File) => photo(`${file.name}.jpg`),
    show: () => {
      const address = `here:${++last}`
      shown.add(address)
      return address
    },
    letGo: (address: string) => void shown.delete(address),
    pictureSize: async () => ({ width: 800, height: 600 }),
    videoSize: async () => ({ width: 640, height: 360, seconds: 30 }),
    ...more,
  }
}

/** What a test settles by hand. */
function held<T>() {
  let come: (value: T) => void = () => undefined
  const answer = new Promise<T>((resolve) => (come = resolve))
  return { answer, come }
}

const settled = () => new Promise((resolve) => setTimeout(resolve))
const names = (draft: DraftFiles) => draft.store.getState().images.map(({ file }) => file.name)
const uploads = (draft: DraftFiles) => draft.store.getState().images.map(({ upload }) => upload)

describe('the files of a draft', () => {
  const said = vi.fn()
  const start = async (kind: 'post' | 'comment', on: DraftDevice = device(), limit = 10) => {
    const draft = draftFiles({ kind, limit, device: on, onProblem: said })
    const close = draft.open()
    await settled()
    return { draft, close }
  }

  beforeEach(() => {
    said.mockReset()
    vi.mocked(uploadToStorage).mockReset().mockResolvedValue('to_process/a/1.jpg')
  })

  it('uploads a photo of a post as it is picked, and tells how much of it went', async () => {
    const path = held<string>()
    vi.mocked(uploadToStorage).mockImplementation((_file, { onProgress }) => {
      onProgress(0.5)
      return path.answer
    })
    const { draft } = await start('post')
    await draft.add([photo()])
    expect(draft.store.getState().images).toEqual([
      expect.objectContaining({ url: 'here:1', width: 800, height: 600, altText: '', upload: { part: 0.5 } }),
    ])
    path.come('to_process/a/2.jpg')
    await settled()
    expect(uploads(draft)).toEqual([{ part: 1, path: 'to_process/a/2.jpg' }])
  })

  it('leaves the photos of a comment to go with it', async () => {
    const { draft } = await start('comment')
    await draft.add([photo()])
    expect(names(draft)).toEqual(['photo.jpg'])
    expect(uploads(draft)).toEqual([undefined])
    expect(uploadToStorage).not.toHaveBeenCalled()
  })

  it('has a photo that the server does not take made a JPEG, in its place among the others', async () => {
    const made = held<File | null>()
    const { draft } = await start('post', device({ toJpeg: () => made.answer }))
    const adding = draft.add([photo('1.jpg'), photo('2.heic', 'image/heic'), photo('3.jpg')])
    await settled()
    expect(draft.store.getState()).toMatchObject({ images: [], waiting: 3, converting: 1 })
    made.come(photo('2.jpg'))
    await adding
    expect(names(draft)).toEqual(['1.jpg', '2.jpg', '3.jpg'])
    expect(draft.store.getState()).toMatchObject({ waiting: 0, converting: 0 })
  })

  it('names one that can not be opened', async () => {
    const { draft } = await start('post', device({ toJpeg: async () => null, pictureSize: async () => null }))
    await draft.add([photo('a.heic', 'image/heic')])
    expect(said).toHaveBeenLastCalledWith('“a.heic” couldn’t be opened as a picture.')
    await draft.add([photo('b.jpg')])
    expect(said).toHaveBeenLastCalledWith('“b.jpg” couldn’t be opened as a picture.')
    expect(names(draft)).toEqual([])
    expect(uploadToStorage).not.toHaveBeenCalled()
  })

  it('says what is too large, too long or of another kind before anything is uploaded', async () => {
    const { draft } = await start('post', device({ videoSize: async () => ({ width: 1, height: 1, seconds: 61 }) }))
    await draft.add([photo('big.jpg', 'image/jpeg', 10 * 1024 * 1024 + 1), video('big.mp4', 1001), video('long.mp4'), photo('notes.txt', 'text/plain')])
    expect(said.mock.calls).toEqual([
      [
        '“big.jpg” is too big: up to 10 MB. “big.mp4” is too big: up to 0 MB. “long.mp4” is too long: up to 1 minute. ' +
          '“notes.txt”: only JPG, PNG, WebP, GIF or HEIC photos, and MP4, MOV or WebM videos.',
      ],
    ])
    expect(uploadToStorage).not.toHaveBeenCalled()
  })

  it('takes videos for a post only, at most four, also one that this device can not read', async () => {
    const reads = [{ width: 640, height: 360, seconds: 30 }, null]
    const { draft } = await start('post', device({ videoSize: async () => reads.shift() ?? null }))
    await draft.add(['1', '2', '3', '4', '5'].map((name) => video(name)))
    expect(names(draft)).toEqual(['1', '2', '3', '4'])
    expect(draft.store.getState().images.map((image) => image.video?.duration)).toEqual(['0:30', '', '', ''])
    expect(said).toHaveBeenLastCalledWith('A post can have at most 4 videos.')

    const { draft: comment } = await start('comment')
    await comment.add([video()])
    expect(names(comment)).toEqual([])
    expect(said).toHaveBeenLastCalledWith('“clip.mp4”: only JPG, PNG, WebP, GIF or HEIC.')
  })

  it('keeps to the limit also when more are picked before the first are read, and says so once', async () => {
    const reading = held<{ width: number; height: number }>()
    const { draft } = await start('comment', device({ pictureSize: () => reading.answer }))
    const first = draft.add(Array.from({ length: 6 }, (_, n) => photo(`a${n}`)))
    const then = draft.add(Array.from({ length: 6 }, (_, n) => photo(`b${n}`)))
    expect(said).not.toHaveBeenCalled()
    reading.come({ width: 1, height: 1 })
    await Promise.all([first, then])
    expect(names(draft)).toHaveLength(10)
    expect(said.mock.calls).toEqual([['A comment can have at most 10 photos.']])
  })

  it('gives back the room of what it refused, and of what was taken out', async () => {
    const { draft } = await start('comment', device(), 1)
    await draft.add([photo('notes.txt', 'text/plain')])
    await draft.add([photo('a.jpg')])
    draft.remove(draft.store.getState().images[0])
    await draft.add([photo('b.jpg')])
    expect(names(draft)).toEqual(['b.jpg'])
    draft.clear()
    await draft.add([photo('c.jpg')])
    expect(names(draft)).toEqual(['c.jpg'])
  })

  it('stops the upload of one taken out, and lets go of it', async () => {
    let signal: AbortSignal | undefined
    vi.mocked(uploadToStorage).mockImplementation((_file, options) => {
      signal = options.signal
      return new Promise(() => undefined)
    })
    const on = device()
    const { draft } = await start('post', on)
    await draft.add([photo()])
    const [image] = draft.store.getState().images
    draft.setAltFor(image.id)
    draft.remove(image)
    expect(signal!.aborted).toBe(true)
    expect(on.shown.size).toBe(0)
    expect(draft.store.getState()).toMatchObject({ images: [], altFor: null })
    expect(said).toHaveBeenLastCalledWith('')
  })

  it('uploads one that failed again', async () => {
    vi.mocked(uploadToStorage).mockRejectedValueOnce(new ApiError(0, 'UPLOAD_FAILED', 'No luck'))
    const { draft } = await start('post')
    await draft.add([photo()])
    await settled()
    expect(uploads(draft)).toEqual([{ part: 0, error: 'No luck' }])
    draft.retry(draft.store.getState().images[0])
    expect(uploads(draft)).toEqual([{ part: 0 }])
    await settled()
    expect(uploads(draft)).toEqual([{ part: 1, path: 'to_process/a/1.jpg' }])
  })

  it('keeps what each picture is said to show', async () => {
    const { draft } = await start('comment')
    await draft.add([photo('a.jpg'), photo('b.jpg')])
    draft.setAltFor(draft.store.getState().images[1].id)
    draft.setAlt(' A cat ')
    expect(draft.ready().map(({ altText }) => altText)).toEqual(['', 'A cat'])
  })

  it('stops with its form: uploads, and lets go of every picture, also of one still being read', async () => {
    const signals: AbortSignal[] = []
    vi.mocked(uploadToStorage).mockImplementation((_file, options) => {
      signals.push(options.signal)
      return new Promise(() => undefined)
    })
    const reading = held<{ width: number; height: number }>()
    const reads = [Promise.resolve({ width: 1, height: 1 }), reading.answer]
    const on = device({ pictureSize: () => reads.shift()! })
    const { draft, close } = await start('post', on)
    await draft.add([photo('a.jpg')])
    const late = draft.add([photo('b.jpg')])
    close()
    expect(signals.map(({ aborted }) => aborted)).toEqual([true])
    reading.come({ width: 1, height: 1 })
    await late
    expect(on.shown.size).toBe(0)
    expect(uploadToStorage).toHaveBeenCalledTimes(1)
  })

  it('tells its form how many more may go, those being read counted', async () => {
    const reading = held<{ width: number; height: number }>()
    const { draft } = await start('comment', device({ pictureSize: () => reading.answer }), 3)
    let form: ReturnType<typeof useDraftFiles>
    const Form = () => {
      form = useDraftFiles(draft)
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Form)))
    expect(form!).toMatchObject({ room: 3, full: false })
    let added: Promise<void>
    await act(async () => {
      added = draft.add([photo('a.jpg'), photo('b.jpg')])
    })
    expect(form!).toMatchObject({ room: 1, full: false, reading: true })
    await act(async () => {
      reading.come({ width: 1, height: 1 })
      await added
      await draft.add([photo('c.jpg')])
    })
    expect(form!).toMatchObject({ room: 0, full: true, reading: false })
    await act(async () => root.unmount())
  })

  it('changes nothing while its form is sending it', async () => {
    const { draft } = await start('comment')
    await draft.add([photo('a.jpg')])
    let form: ReturnType<typeof useDraftFiles>
    const Form = ({ locked }: { locked: boolean }) => {
      form = useDraftFiles(draft, locked)
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Form, { locked: true })))
    await act(async () => {
      await form.add([photo('late.jpg')])
      form.remove(form.images[0])
      form.setAltFor(form.images[0].id)
    })
    expect(form!).toMatchObject({ altFor: null, locked: true, full: false, reading: false, unsent: false })
    expect(names(draft)).toEqual(['a.jpg'])

    await act(async () => root.render(createElement(Form, { locked: false })))
    await act(async () => form.remove(form.images[0]))
    expect(form!.images).toEqual([])
    await act(async () => root.unmount())
  })
})
