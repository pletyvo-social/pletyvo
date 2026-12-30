import { ApiError } from '@pletyvo/api-client/api'
import { uploadToStorage } from '@pletyvo/api-client/uploads'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { heic, jpeg, pick, stubPictures } from '../test/pictures'
import { readHeic } from '../lib/heic'
import { Composer } from './Composer'

vi.mock('../lib/heic', async (original) => ({ ...(await original<object>()), readHeic: vi.fn() }))
vi.mock('@pletyvo/core/instance', () => ({
  loadInstance: () => Promise.resolve({ video: { maxBytes: 1000, maxSeconds: 60 } }),
}))
vi.mock('@pletyvo/api-client/uploads', async (original) => ({ ...(await original<object>()), uploadToStorage: vi.fn() }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('Composer', () => {
  let host: HTMLDivElement
  let root: Root
  const onSubmit = vi.fn()

  beforeEach(() => {
    stubPictures()
    vi.mocked(uploadToStorage).mockReset().mockResolvedValue('to_process/a/1.jpg')
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    onSubmit.mockReset().mockResolvedValue(undefined)
    act(() =>
      root.render(createElement(Composer, { label: 'New post', placeholder: '', onSubmit, place: 'ownWall' })),
    )
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!

  it('publishes photos without words', async () => {
    expect(submit().disabled).toBe(true)
    await pick(host, [jpeg()])
    expect(host.querySelectorAll('img')).toHaveLength(1)
    expect(submit().disabled).toBe(false)
    await act(async () => submit().click())
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ text: '', images: [expect.objectContaining({ width: 800, height: 600 })] }),
    )
  })

  it('uploads a HEIC photo as a JPEG, in its place among the others, and waits for it', async () => {
    let finish: (file: File | null) => void = () => undefined
    vi.mocked(readHeic).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const [first, made, last] = [jpeg('1.jpg'), jpeg('2.jpg'), jpeg('3.jpg')]
    await pick(host, [first, heic('2.heic', ''), last])
    expect(submit().disabled).toBe(true)
    expect(host.textContent).toContain('Preparing the photo…')
    await act(async () => finish(made))
    expect(host.textContent).not.toContain('Preparing the photo…')
    expect(vi.mocked(uploadToStorage).mock.calls.map(([file]) => file)).toEqual([first, made, last])
    expect(submit().disabled).toBe(false)
  })

  it('names a HEIC photo that can not be read', async () => {
    vi.mocked(readHeic).mockResolvedValue(null)
    await pick(host, [heic('IMG_7.HEIC')])
    expect(host.textContent).toContain('“IMG_7.HEIC” couldn’t be opened as a picture.')
    expect(uploadToStorage).not.toHaveBeenCalled()
  })

  it('waits for the uploads, and tries a failed one again', async () => {
    let finish: (path: string) => void = () => undefined
    vi.mocked(uploadToStorage).mockImplementation((_file, { onProgress }) => {
      onProgress(0.5)
      return new Promise((resolve) => {
        finish = resolve
      })
    })
    await pick(host, [jpeg()])
    expect(host.querySelector('progress')!.value).toBe(0.5)
    expect(submit().disabled).toBe(true)
    await act(async () => finish('to_process/a/2.jpg'))
    expect(host.querySelector('progress')).toBeNull()
    expect(submit().disabled).toBe(false)

    vi.mocked(uploadToStorage).mockRejectedValueOnce(new ApiError(0, 'UPLOAD_FAILED', 'No luck'))
    await pick(host, [jpeg('second.jpg')])
    expect(submit().disabled).toBe(true)
    const again = [...host.querySelectorAll('button')].find((b) => b.title === 'No luck')!
    vi.mocked(uploadToStorage).mockResolvedValue('to_process/a/3.jpg')
    await act(async () => again.click())
    expect(submit().disabled).toBe(false)
    await act(async () => submit().click())
    expect(
      (onSubmit.mock.calls[0][0] as { images: { upload: { path: string } }[] }).images.map((i) => i.upload.path),
    ).toEqual(['to_process/a/2.jpg', 'to_process/a/3.jpg'])
  })

  it('takes videos within the limits, and stops the upload of one removed', async () => {
    readVideos(30)
    let signal: AbortSignal | undefined
    vi.mocked(uploadToStorage).mockImplementation((_file, options) => {
      signal = options.signal
      return new Promise(() => undefined)
    })
    const video = (name: string, size = 10) => new File([new Uint8Array(size)], name, { type: 'video/mp4' })
    await pick(host, [video('big.mp4', 1001)])
    expect(host.textContent).toContain('“big.mp4” is too big')
    await pick(host, [video('clip.mp4')])
    expect(host.querySelector('li')!.textContent).toContain('0:30')
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove video 1"]')!.click())
    expect(signal!.aborted).toBe(true)

    readVideos(61)
    await pick(host, [video('long.mp4')])
    expect(host.textContent).toContain('“long.mp4” is too long: up to 1 minute.')

    readVideos(5)
    await pick(host, ['1', '2', '3', '4', '5'].map((n) => video(`${n}.mp4`)))
    expect(host.querySelectorAll('li')).toHaveLength(4)
    expect(host.textContent).toContain('at most 4 videos')
  })
})

/** jsdom reads no videos: each says it is `seconds` long. */
function readVideos(seconds: number) {
  vi.restoreAllMocks()
  vi.spyOn(HTMLMediaElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'duration', { configurable: true, value: seconds })
    queueMicrotask(() => this.onloadedmetadata?.(new Event('loadedmetadata')))
  })
}
