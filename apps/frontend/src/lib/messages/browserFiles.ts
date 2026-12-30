import { attachmentLink } from '@pletyvo/core/messages/api'
import { INLINE_IMAGE_TYPES, PREVIEW_PX, shownType } from '@pletyvo/core/messages/files'
import {
  type AttachmentRef,
  decryptFile,
  decryptFileStream,
  E2eeError,
  encryptFile,
  FILE_CHUNK_BYTES,
  fromBase64Url,
  generateFileKey,
  MAX_FILE_BYTES,
} from '@pletyvo/e2ee'
import type { MessageAttachment } from '@pletyvo/types'

/*
 * How the browser encrypts, decrypts and shrinks the files of messages
 * (@pletyvo/core/messages/files).
 */

/** Above this, a file is encrypted in a worker, a chunk at a time. */
const WORKER_FROM_BYTES = 16 * FILE_CHUNK_BYTES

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

/**
 * Downloads `attachment` of a message and decrypts it with the key its
 * message carries. The link may be on another origin (the media address):
 * it needs no sign-in, and only the key opens what it serves.
 */
export async function downloadAttachment(
  chatPath: string,
  attachment: MessageAttachment,
  ref: AttachmentRef,
  onProgress?: (fraction: number) => void,
): Promise<Blob> {
  const link = await attachmentLink(chatPath, attachment.id)
  const res = await fetch(link.url, { credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!res.ok || !res.body) throw new E2eeError('file_corrupt', `The file answered ${res.status}`)
  const key = fromBase64Url(ref.key)
  const type = shownType(ref)
  if (link.size <= WORKER_FROM_BYTES) {
    const plain = await decryptFile(key, new Uint8Array(await res.arrayBuffer()))
    return new Blob([plain as BlobPart], { type })
  }
  // Whole only once the stream ends: a file cut short rejects here.
  const plain = await new Response(res.body.pipeThrough(counted(link.size, onProgress)).pipeThrough(decryptFileStream(key))).blob()
  return new Blob([plain], { type })
}

/** Passes bytes on, telling how much of `total` went through. */
function counted(total: number, onProgress?: (fraction: number) => void): TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>> {
  let done = 0
  return new TransformStream({
    transform(piece, controller) {
      done += piece.length
      onProgress?.(Math.min(1, done / total))
      controller.enqueue(piece)
    },
  })
}
