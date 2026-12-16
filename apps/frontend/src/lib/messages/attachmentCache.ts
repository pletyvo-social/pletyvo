import type { AttachmentRef } from '@pletyvo/e2ee'
import { onSignedOut } from '../session'
import type { MessageAttachment } from './api'
import { downloadAttachment } from './files'

/*
 * Files of messages already downloaded and decrypted, in memory while the
 * person stays signed in: a picture scrolled past and back isn't fetched
 * again. Up to 100 MiB: past that, the ones shown longest ago are let go
 * of (a page still showing one keeps it), and fetched again when shown
 * again. Never stored.
 */

const MAX_BYTES = 100 * 1024 * 1024

type Entry = { blob: Promise<Blob>; bytes: number }

/** The most recently shown last. */
let cache = new Map<string, Entry>()
let held = 0

onSignedOut(() => {
  cache = new Map()
  held = 0
})

export function attachmentBlob(conversationId: string, attachment: MessageAttachment, ref: AttachmentRef): Promise<Blob> {
  const key = `${conversationId}:${attachment.id}`
  const known = cache.get(key)
  if (known) {
    cache.delete(key)
    cache.set(key, known)
    return known.blob
  }
  const entry: Entry = { blob: downloadAttachment(conversationId, attachment, ref), bytes: 0 }
  const mine = cache
  cache.set(key, entry)
  entry.blob.then(
    (blob) => {
      // Let go of meanwhile, or of a sign-in that ended.
      if (cache !== mine || cache.get(key) !== entry) return
      entry.bytes = blob.size
      held += blob.size
      for (const [oldKey, old] of cache) {
        if (held <= MAX_BYTES || oldKey === key) break
        cache.delete(oldKey)
        held -= old.bytes
      }
    },
    // A failure is tried again next time.
    () => {
      if (cache.get(key) === entry) cache.delete(key)
    },
  )
  return entry.blob
}
