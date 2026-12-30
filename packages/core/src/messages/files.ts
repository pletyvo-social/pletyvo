import { upload } from '@pletyvo/api-client/api'
import { type AttachmentRef, MAX_ATTACHMENTS, MAX_FILE_BYTES, toBase64Url } from '@pletyvo/e2ee'
import type { MessageAttachment } from '@pletyvo/types'
import { messagePlatform } from './platform'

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

/** Videos this app plays in the page, each only with what `videoType` tells of it. */
const INLINE_VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime'])

/*
 * A video names its size and length in parameters of its media type, as a
 * preview names its picture: the place for it is there before it's
 * downloaded. A round one, recorded in the app, says so too. An app that
 * doesn't know them shows a file to download.
 */
const VIDEO_SIZE = /;\s*pletyvo-size=(\d{1,4})x(\d{1,4})\s*(?:;|$)/
const VIDEO_SECONDS = /;\s*pletyvo-seconds=(\d{1,5})\s*(?:;|$)/
const ROUND = /;\s*pletyvo-round=1\s*(?:;|$)/

export type VideoInfo = { width: number; height: number; seconds: number; round: boolean }

/** What a video recorded in the app is marked with, until it is made ready to send. */
export const roundType = (base: string) => `${base}; pletyvo-round=1`

/** Whether `type` marks a round video. */
export const isRound = (type: string) => ROUND.test(type)

/** The media type a video is sent with. */
export function videoType(base: string, { width, height, seconds, round }: VideoInfo): string {
  const type = `${base}; pletyvo-size=${width}x${height}; pletyvo-seconds=${Math.max(1, Math.round(seconds))}`
  return round ? roundType(type) : type
}

/** What the media type of `ref` tells of a video this app plays in the page; null for any other file. */
export function videoInfo(ref: { type: string }): VideoInfo | null {
  if (!INLINE_VIDEO_TYPES.has(baseType(ref.type))) return null
  const size = VIDEO_SIZE.exec(ref.type)
  const seconds = VIDEO_SECONDS.exec(ref.type)
  // From whoever sent it: a side of nothing would leave no place for it.
  if (!size || !seconds || Number(size[1]) === 0 || Number(size[2]) === 0) return null
  return { width: Number(size[1]), height: Number(size[2]), seconds: Number(seconds[1]), round: isRound(ref.type) }
}

/**
 * What a downloaded file is given to the page as: a picture or a video as
 * itself, any other as bytes to save, never as a type the browser would run
 * (HTML, SVG) from this app's origin.
 */
export const shownType = (ref: AttachmentRef) => (isInlineImage(ref) || videoInfo(ref) ? baseType(ref.type) : 'application/octet-stream')

/** The longer side of a preview, in pixels. */
export const PREVIEW_PX = 480

/** Why a pick can't be sent as it is. */
export type PickProblem = 'tooLarge' | 'tooMany' | 'videoTooLong' | 'videoTooLarge'

/** What's wrong with sending `files` in one message, if anything. Checked before encrypting. */
export function pickProblem(files: { size: number }[]): PickProblem | null {
  if (files.length > MAX_ATTACHMENTS) return 'tooMany'
  if (files.some((file) => file.size > MAX_FILE_BYTES)) return 'tooLarge'
  return null
}

/**
 * Which of `files` get a preview: pictures and videos, while the message
 * stays within its files (a preview counts as one).
 */
export function previewed(files: { type: string }[]): boolean[] {
  let room = MAX_ATTACHMENTS - files.length
  return files.map((file) => {
    if (room <= 0 || !(INLINE_IMAGE_TYPES.has(file.type) || videoInfo(file))) return false
    room--
    return true
  })
}

/** An uploaded file: its id here (for `attachmentIds`) and its ref (for the payload). */
export type SealedFile = { id: string; ref: FileRef }

/** Encrypts and uploads one file for the chat at `chatPath`, telling how far the upload got. */
export async function sealAndUpload(
  chatPath: string,
  file: Blob,
  meta: { name: string; type: string },
  { onProgress, signal }: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<SealedFile> {
  const { key, sealed } = await messagePlatform().files.seal(file)
  const form = new FormData()
  form.append('file', sealed, 'file')
  const stored = await upload<MessageAttachment>(`${chatPath}/attachments`, form, {
    signal,
    onProgress: (sent, total) => onProgress?.(Math.min(1, sent / (total ?? sealed.size))),
  })
  const ref: FileRef = { id: stored.ref, key: toBase64Url(key), name: meta.name, type: meta.type, size: file.size }
  return { id: stored.id, ref }
}
