import { IMAGE_TYPES } from '@pletyvo/core/myProfile'

/** Sharp at the largest a group's picture is shown. */
const SIDE = 192
/** The most its data URL takes: it goes, encrypted, to each person with the name. */
const MOST_CHARS = 65_536
const MOST_BYTES = 10 * 1024 * 1024

/** `file` as a group's picture: the middle square of it, small, as a data URL. Null when it can't be one. */
export async function groupPicture(file: File): Promise<string | null> {
  if (!IMAGE_TYPES.includes(file.type) || file.size > MOST_BYTES) return null
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return null
  }
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = SIDE
    const side = Math.min(bitmap.width, bitmap.height)
    canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIDE, SIDE)
    // Safari writes no WebP from a canvas and answers a PNG, which can be too large for a photo.
    for (const [type, quality] of [['image/webp', 0.85], ['image/jpeg', 0.85], ['image/jpeg', 0.6]] as const) {
      const data = canvas.toDataURL(type, quality)
      if (data.startsWith(`data:${type}`) && data.length <= MOST_CHARS) return data
    }
    return null
  } finally {
    bitmap.close()
  }
}
