import i18n from '../i18n'
import { api, ApiError } from './api'

/*
 * Photos and videos of new posts go straight to the server's storage (S3,
 * or the server itself when it keeps files on its own disk), through a link
 * asked for each file; the post then names them (lib/pendingPosts.ts).
 * Other pictures go through `POST /media` (lib/media.ts).
 */

export const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm']

/** Types some systems don't know, or call otherwise, by the file's extension. */
const BY_EXTENSION: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }

/** The file's type as the server names it. */
export function typeOfFile(file: File): string {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  return !file.type || file.type === 'video/x-m4v' ? (BY_EXTENSION[extension] ?? file.type) : file.type
}

/** `UploadLink`, as the backend serves it. */
type UploadLink = { path: string; url: string; headers: Record<string, string> }

/** A server that keeps files itself takes them here: on this origin, as the rest of the API. */
const OWN_PATH = '/api/v1/uploads/file'

function addressOf(url: string): string {
  const { pathname, search } = new URL(url)
  return pathname === OWN_PATH ? pathname + search : url
}

/**
 * Uploads a file of a new post; its path, for `uploads` of the post.
 * `onProgress` gets how much of it went, 0 to 1. `signal` stops it,
 * rejecting with an `AbortError`.
 */
export async function uploadToStorage(
  file: File,
  { onProgress, signal }: { onProgress: (part: number) => void; signal: AbortSignal },
): Promise<string> {
  const link = await api<UploadLink>('/uploads', { method: 'POST', body: { type: typeOfFile(file), size: file.size } })
  await new Promise<void>((resolve, reject) => {
    const stopped = () => reject(new DOMException('The upload was stopped', 'AbortError'))
    if (signal.aborted) return stopped()
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', addressOf(link.url))
    for (const [name, value] of Object.entries(link.headers)) xhr.setRequestHeader(name, value)
    xhr.upload.onprogress = (e) => onProgress(e.total ? e.loaded / e.total : 0)
    const failed = () => reject(new ApiError(xhr.status, 'UPLOAD_FAILED', i18n.t('composer.errors.upload', { name: file.name })))
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : failed())
    xhr.onerror = failed
    xhr.onabort = stopped
    signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(file)
  })
  return link.path
}
