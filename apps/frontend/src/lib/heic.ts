import { IMAGE_TYPES } from '@pletyvo/core/myProfile'
import { decodeHeic } from './heicDecoder'

/*
 * iPhones save photos as HEIC, which neither the server nor most browsers
 * read. A picked one becomes a JPEG here, on the device, before anything
 * else looks at it: previews, size limits and encrypted messages then work
 * as with any other photo.
 */

/** For `accept` of a file input. The extensions are for systems that know no type for HEIC. */
export const PICTURE_ACCEPT = [...IMAGE_TYPES, 'image/heic', 'image/heif', '.heic', '.heif'].join(',')

/** The longer side of the JPEG: twice what the server keeps, and within what every browser's canvas holds. */
const MAX_PX = 4096
const QUALITY = 0.9

/** Whether `file` is a HEIC picture, by its type, or by its extension when the system names no type. */
export const isHeic = (file: File) =>
  file.type ? /^image\/hei[cf](-sequence)?$/i.test(file.type) : /\.hei[cf]$/i.test(file.name)

/** A HEIC picture as a JPEG, with none of its metadata; null when it can't be read. */
export async function readHeic(file: File): Promise<File | null> {
  try {
    const canvas = (await drawnByBrowser(file)) ?? (await drawnByDecoder(file))
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY))
    const name = `${file.name.replace(/\.hei[cf]$/i, '')}.jpg`
    return jpeg && new File([jpeg], name, { type: 'image/jpeg', lastModified: file.lastModified })
  } catch {
    return null
  }
}

/** Safari reads HEIC itself; null in browsers that don't. */
async function drawnByBrowser(file: File): Promise<HTMLCanvasElement | null> {
  const url = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => resolve(null)
      img.src = url
    })
    return image && draw(image, image.naturalWidth, image.naturalHeight).canvas
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function drawnByDecoder(file: File): Promise<HTMLCanvasElement> {
  const bitmap = await decodeHeic(file)
  const { canvas, context } = draw(bitmap, bitmap.width, bitmap.height)
  bitmap.close()
  if (await isDisplayP3(file)) {
    // The decoder leaves colours as the file has them, and the canvas took
    // them for sRGB: named what they are, they are converted.
    const { width, height } = canvas
    const { data } = context.getImageData(0, 0, width, height)
    context.putImageData(new ImageData(data, width, height, { colorSpace: 'display-p3' }), 0, 0)
  }
  return canvas
}

function draw(image: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, MAX_PX / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No canvas to draw on')
  // JPEG has no transparency: what is see-through would turn black.
  context.fillStyle = 'white'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return { canvas, context }
}

/** Whether the picture's colour profile is Display P3, as in iPhone photos. It stands before the picture itself. */
async function isDisplayP3(file: Blob): Promise<boolean> {
  const start = new TextDecoder('latin1').decode(await file.slice(0, 64 * 1024).arrayBuffer())
  // The profile's name is in UTF-16.
  return start.replaceAll('\0', '').includes('Display P3')
}
