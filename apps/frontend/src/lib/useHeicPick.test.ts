import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { heic, jpeg } from '../test/pictures'
import { readHeic } from './heic'
import { useHeicPick } from './useHeicPick'

vi.mock('./heic', async (original) => ({ ...(await original<object>()), readHeic: vi.fn() }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let form: ReturnType<typeof useHeicPick<'avatar' | 'cover'>>
let finish: ((file: File | null) => void)[]
const done = vi.fn()

beforeEach(() => {
  done.mockReset()
  finish = []
  vi.mocked(readHeic).mockImplementation(() => new Promise((resolve) => finish.push(resolve)))
  root = createRoot(document.createElement('div'))
  function Form() {
    form = useHeicPick()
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
