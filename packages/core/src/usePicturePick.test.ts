import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import './test/askedServer'
import { usePicturePick } from './usePicturePick'

const jpeg = (name = 'photo.jpg') => new File(['x'], name, { type: 'image/jpeg' })
const heic = (name = 'photo.heic') => new File(['x'], name, { type: 'image/heic' })

let root: Root
let form: ReturnType<typeof usePicturePick<'avatar' | 'cover'>>
let finish: ((file: File | null) => void)[]
const done = vi.fn()

beforeEach(() => {
  done.mockReset()
  finish = []
  const device = {
    isForeign: (file: File) => file.type === 'image/heic',
    toJpeg: () => new Promise<File | null>((resolve) => finish.push(resolve)),
  }
  root = createRoot(document.createElement('div'))
  function Form() {
    form = usePicturePick(device)
    return null
  }
  act(() => root.render(createElement(Form)))
})
afterEach(() => act(() => root.unmount()))

it('hands other pictures over at once', () => {
  const file = jpeg()
  act(() => form.read('avatar', file, done))
  expect(done).toHaveBeenCalledWith(file)
  expect(form.reading).toBe(false)
})

it('hands over the JPEG of a HEIC once it is ready', async () => {
  act(() => form.read('avatar', heic(), done))
  expect(form.reading).toBe(true)
  const file = jpeg()
  await act(async () => finish[0](file))
  expect(done).toHaveBeenCalledExactlyOnceWith(file)
  expect(form.reading).toBe(false)
})

it('drops one replaced by a later pick, but not that of another place', async () => {
  const cover = vi.fn()
  act(() => form.read('avatar', heic(), done))
  act(() => form.read('cover', heic(), cover))
  const later = jpeg('later.jpg')
  act(() => form.read('avatar', later, done))
  await act(async () => finish.forEach((f) => f(jpeg('old.jpg'))))
  expect(done).toHaveBeenCalledExactlyOnceWith(later)
  expect(cover).toHaveBeenCalledOnce()
})

it('drops one cancelled, or whose form is gone', async () => {
  act(() => form.read('avatar', heic(), done))
  act(() => form.cancel('avatar'))
  expect(form.reading).toBe(false)
  act(() => form.read('cover', heic(), done))
  act(() => root.unmount())
  await act(async () => finish.forEach((f) => f(jpeg())))
  expect(done).not.toHaveBeenCalled()
  root = createRoot(document.createElement('div'))
})
