import type { MediaKind } from '@pletyvo/types'
import { api } from './api'

/**
 * Uploads a picture to `POST /api/v1/media`: its id there, and an address
 * that shows it. The server strips its metadata and stores WebP sized for
 * `kind`.
 */
export async function uploadPicture(kind: MediaKind, file: File, altText?: string): Promise<{ id: string; smallUrl: string }> {
  const form = new FormData()
  // The fields before the file, so the server reads them first.
  form.append('kind', kind)
  if (altText) form.append('altText', altText)
  form.append('file', file)
  return api('/media', { method: 'POST', form })
}

/** As `uploadPicture()`, for its id alone. */
export const uploadImage = async (kind: MediaKind, file: File, altText?: string): Promise<string> =>
  (await uploadPicture(kind, file, altText)).id
