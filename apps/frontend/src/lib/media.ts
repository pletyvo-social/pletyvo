import { api } from './api'

export type MediaKind = 'avatar' | 'cover' | 'post_image' | 'sticker'

/**
 * Uploads a picture to `POST /api/v1/media` and gives its id; the server
 * strips its metadata and stores WebP sized for `kind`.
 */
export async function uploadImage(kind: MediaKind, file: File, altText?: string): Promise<string> {
  const form = new FormData()
  // The fields before the file, so the server reads them first.
  form.append('kind', kind)
  if (altText) form.append('altText', altText)
  form.append('file', file)
  return (await api<{ id: string }>('/media', { method: 'POST', form })).id
}
