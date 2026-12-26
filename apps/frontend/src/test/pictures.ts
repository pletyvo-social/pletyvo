import { act } from 'react'
import { vi } from 'vitest'

/**
 * jsdom reads no pictures: object URLs and `Image` loading are stubbed, so
 * a picked file reads as a 800×600 picture. Call in `beforeEach`; Vitest's
 * `vi.unstubAllGlobals()` undoes it. With `held`, pictures load only when
 * the returned `load()` is called, one waiting picture each time.
 */
export function stubPictures({ held = false } = {}) {
  const waiting: (() => void)[] = []
  let next = 0
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => `blob:picture-${(next += 1)}`),
    revokeObjectURL: vi.fn(),
  }))
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 800
      naturalHeight = 600
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_: string) {
        if (held) waiting.push(() => this.onload?.())
        else queueMicrotask(() => this.onload?.())
      }
    },
  )
  return {
    /** Loads the pictures waiting now, and those their loading asks for, until none waits. */
    async load() {
      await act(async () => {
        while (waiting.length > 0) {
          waiting.shift()!()
          await Promise.resolve()
          await new Promise((resolve) => setTimeout(resolve))
        }
      })
    },
  }
}

/** A JPEG file as a file input or a paste hands it over. */
export const jpeg = (name = 'photo.jpg') => new File([new Uint8Array([0xff, 0xd8, 0xff])], name, { type: 'image/jpeg' })

/** Picks `files` in the file input inside `host`, as the browser would. */
export async function pick(host: HTMLElement, files: File[]) {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

/** A HEIC file as a file input hands it over; `type` is empty on systems that know none for it. */
export const heic = (name = 'IMG_1.HEIC', type = 'image/heic') => new File([new Uint8Array([0, 0, 0, 24])], name, { type })
