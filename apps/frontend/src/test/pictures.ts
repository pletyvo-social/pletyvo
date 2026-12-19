import { act } from 'react'
import { vi } from 'vitest'

/**
 * jsdom reads no pictures: object URLs and `Image` loading are stubbed, so
 * a picked file reads as a 800×600 picture. Call in `beforeEach`; Vitest's
 * `vi.unstubAllGlobals()` undoes it.
 */
export function stubPictures() {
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
        queueMicrotask(() => this.onload?.())
      }
    },
  )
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
