import {
  type AttachmentRef,
  decryptFile,
  decryptFileStream,
  E2eeError,
  encryptFile,
  FILE_CHUNK_BYTES,
  fromBase64Url,
  generateFileKey,
  MAX_ATTACHMENTS,
  MAX_FILE_BYTES,
  toBase64Url,
} from '@pletyvo/e2ee'
import { upload } from '../api'
import { attachmentLink, type MessageAttachment } from './api'

/*
 * Files of encrypted messages. A file is encrypted on the device under a
 * key of its own, then uploaded: the server gets the ciphertext only. The
 * name, the type and the key go inside the message (`AttachmentRef`). A
 * picture gets a small preview, made here and sent as one more encrypted
 * file. A ref holds only id, key, name, type and size (the package drops
 * any other field), so the preview names its picture in a parameter of its
 * media type: `image/jpeg; pletyvo-preview-of=<ref id>`. An app that
 * doesn't know it shows one more JPEG.
 */

/** A file's ref, as the message carries it. */
export type FileRef = AttachmentRef

const PREVIEW_PARAM = 'pletyvo-preview-of'

/** The media type of a preview of the file whose ref id is `of`. */
export const previewType = (of: string) => `image/jpeg; ${PREVIEW_PARAM}=${of}`

/** The ref id of the file `ref` is a preview of; null for a file of its own. */
export function previewOf(ref: AttachmentRef): string | null {
  const match = new RegExp(`;\\s*${PREVIEW_PARAM}=([A-Za-z0-9-]+)\\s*(?:;|$)`).exec(ref.type)
  return match ? match[1] : null
}

/** A media type without its parameters, lower case: `image/jpeg`. */
export const baseType = (type: string) => type.split(';', 1)[0].trim().toLowerCase()

/** Pictures shown in the page: no SVG (it can hold scripts). */
export const INLINE_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

/** Whether the file of `ref` is a picture this app shows in the page. */
export const isInlineImage = (ref: AttachmentRef) => INLINE_IMAGE_TYPES.has(baseType(ref.type))

/** Above this, a file is encrypted in a worker, a chunk at a time. */
const WORKER_FROM_BYTES = 16 * FILE_CHUNK_BYTES

/** The longer side of a preview, in pixels. */
const PREVIEW_PX = 480

/** Why a pick can't be sent as it is. */
export type PickProblem = 'tooLarge' | 'tooMany'

/** What's wrong with sending `files` in one message, if anything. Checked before encrypting. */
export function pickProblem(files: { size: number }[]): PickProblem | null {
  if (files.length > MAX_ATTACHMENTS) return 'tooMany'
  if (files.some((file) => file.size > MAX_FILE_BYTES)) return 'tooLarge'
  return null
}

/**
 * Which of `files` get a preview: pictures, while the message stays within
 * its files (a preview counts as one).
 */
export function previewed(files: { type: string }[]): boolean[] {
  let room = MAX_ATTACHMENTS - files.length
  return files.map((file) => {
    if (room <= 0 || !INLINE_IMAGE_TYPES.has(file.type)) return false
    room--
    return true
  })
}

function encryptInWorker(file: Blob, key: Uint8Array): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./fileWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<{ blob?: Blob; error?: string }>) => {
      worker.terminate()
      if (event.data.blob) resolve(event.data.blob)
      else reject(new E2eeError(event.data.error === 'file_too_large' ? 'file_too_large' : 'invalid_input'))
    }
    worker.onerror = () => {
      worker.terminate()
      reject(new E2eeError('invalid_input', 'The file could not be encrypted'))
    }
    worker.postMessage({ file, key })
  })
}

/** `file` encrypted under a new key of its own. */
export async function encryptBlob(file: Blob): Promise<{ key: Uint8Array; sealed: Blob }> {
  if (file.size > MAX_FILE_BYTES) throw new E2eeError('file_too_large')
  const key = generateFileKey()
  if (file.size > WORKER_FROM_BYTES && typeof Worker !== 'undefined') return { key, sealed: await encryptInWorker(file, key) }
  const sealed = await encryptFile(key, new Uint8Array(await file.arrayBuffer()))
  return { key, sealed: new Blob([sealed as BlobPart]) }
}

/** A small picture of `file`, made here; null when the browser can't read it as one. */
export async function makePreview(file: Blob): Promise<Blob | null> {
  if (!INLINE_IMAGE_TYPES.has(file.type) || typeof createImageBitmap === 'undefined') return null
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, PREVIEW_PX / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8))
  } catch {
    return null
  }
}

/** An uploaded file: its id here (for `attachmentIds`) and its ref (for the payload). */
export type SealedFile = { id: string; ref: FileRef }

/** Encrypts and uploads one file for `conversationId`, telling how far the upload got. */
export async function sealAndUpload(
  conversationId: string,
  file: Blob,
  meta: { name: string; type: string },
  { onProgress, signal }: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<SealedFile> {
  const { key, sealed } = await encryptBlob(file)
  const form = new FormData()
  form.append('file', sealed, 'file')
  const stored = await upload<MessageAttachment>(`/conversations/${conversationId}/attachments`, form, {
    signal,
    onProgress: (sent, total) => onProgress?.(Math.min(1, sent / (total ?? sealed.size))),
  })
  const ref: FileRef = { id: stored.ref, key: toBase64Url(key), name: meta.name, type: meta.type, size: file.size }
  return { id: stored.id, ref }
}

/**
 * Downloads `attachment` of a message and decrypts it with the key its
 * message carries. The link may be on another origin (the media address):
 * it needs no sign-in, and only the key opens what it serves.
 */
export async function downloadAttachment(conversationId: string, attachment: MessageAttachment, ref: AttachmentRef): Promise<Blob> {
  const link = await attachmentLink(conversationId, attachment.id)
  const res = await fetch(link.url, { credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!res.ok || !res.body) throw new E2eeError('file_corrupt', `The file answered ${res.status}`)
  const key = fromBase64Url(ref.key)
  // What a picture is shown as, else bytes to save: never a type the
  // browser would run (HTML, SVG) from this app's origin.
  const type = isInlineImage(ref) ? baseType(ref.type) : 'application/octet-stream'
  if (link.size <= WORKER_FROM_BYTES) {
    const plain = await decryptFile(key, new Uint8Array(await res.arrayBuffer()))
    return new Blob([plain as BlobPart], { type })
  }
  // Whole only once the stream ends: a file cut short rejects here.
  const plain = await new Response(res.body.pipeThrough(decryptFileStream(key))).blob()
  return new Blob([plain], { type })
}
