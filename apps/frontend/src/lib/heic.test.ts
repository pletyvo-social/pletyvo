import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { heic, jpeg, stubPictures } from '../test/pictures'
import { isHeic, readHeic } from './heic'
import { decodeHeic } from './heicDecoder'

vi.mock('./heicDecoder', () => ({ decodeHeic: vi.fn() }))

const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn(), getImageData: vi.fn(), putImageData: vi.fn() }
const noPictures = () =>
  vi.stubGlobal(
    'Image',
    class {
      onerror: (() => void) | null = null
      set src(_: string) {
        queueMicrotask(() => this.onerror?.())
      }
    },
  )

beforeEach(() => {
  stubPictures()
  vi.mocked(decodeHeic).mockReset()
  vi.clearAllMocks()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => done(new Blob(['jpeg'], { type })))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('isHeic', () => {
  it('goes by the type, and by the extension when the system names none', () => {
    expect(isHeic(heic())).toBe(true)
    expect(isHeic(heic('a.heif', 'image/heif'))).toBe(true)
    expect(isHeic(heic('IMG_1.HEIC', ''))).toBe(true)
    expect(isHeic(jpeg())).toBe(false)
    expect(isHeic(new File([], 'heic.txt', { type: '' }))).toBe(false)
  })
})

describe('readHeic', () => {
  it('makes a JPEG with the browser alone where it can', async () => {
    const read = await readHeic(heic('Kyiv.HEIC'))
    expect(read).toMatchObject({ name: 'Kyiv.jpg', type: 'image/jpeg' })
    expect(decodeHeic).not.toHaveBeenCalled()
  })

  it('decodes it otherwise, scaled down to 4096 pixels', async () => {
    noPictures()
    const bitmap = { width: 8064, height: 6048, close: vi.fn() }
    vi.mocked(decodeHeic).mockResolvedValue(bitmap as never)
    expect(await readHeic(heic())).toMatchObject({ name: 'IMG_1.jpg', type: 'image/jpeg' })
    expect(context.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 4096, 3072)
    expect(bitmap.close).toHaveBeenCalled()
  })

  it('answers null for one nothing can read', async () => {
    noPictures()
    vi.mocked(decodeHeic).mockRejectedValue('HEIF image not found')
    expect(await readHeic(heic())).toBeNull()
  })
})
