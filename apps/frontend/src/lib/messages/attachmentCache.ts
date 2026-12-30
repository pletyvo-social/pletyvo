import { onSignedOut } from '@pletyvo/api-client/session'
import { shownType } from '@pletyvo/core/messages/files'
import type { AttachmentRef } from '@pletyvo/e2ee'
import type { MessageAttachment } from '@pletyvo/types'
import { downloadAttachment } from './browserFiles'

/*
 * Files of messages already downloaded and decrypted, in memory while the
 * person stays signed in: a picture scrolled past and back isn't fetched
 * again. Up to 100 MiB: past that, the ones shown longest ago are let go
 * of (a page still showing one keeps it), and fetched again when shown
 * again. Never stored.
 */

const MAX_BYTES = 100 * 1024 * 1024

/** `watchers`: null once all of it came. */
type Entry = { blob: Promise<Blob>; bytes: number; watchers: Set<(fraction: number) => void> | null }

/** The most recently shown last. */
let cache = new Map<string, Entry>()
let held = 0

onSignedOut(() => {
  cache = new Map()
  held = 0
})

const keyOf = (chatPath: string, attachmentId: string) => `${chatPath}:${attachmentId}`

/** `onProgress` is told how much of it came, 0 to 1, also when someone else asked for it first. */
export function attachmentBlob(
  chatPath: string,
  attachment: MessageAttachment,
  ref: AttachmentRef,
  onProgress?: (fraction: number) => void,
): Promise<Blob> {
  const key = keyOf(chatPath, attachment.id)
  const known = cache.get(key)
  if (known) {
    cache.delete(key)
    cache.set(key, known)
    if (onProgress) known.watchers?.add(onProgress)
    return known.blob
  }
  const watchers = new Set(onProgress ? [onProgress] : [])
  const tell = (fraction: number) => watchers.forEach((watcher) => watcher(fraction))
  return hold(key, downloadAttachment(chatPath, attachment, ref, tell), watchers)
}

/** Keeps what the person sent from here: their own message shows it without downloading it again. */
export function keepAttachment(chatPath: string, attachmentId: string, file: Blob, ref: AttachmentRef): void {
  void hold(keyOf(chatPath, attachmentId), Promise.resolve(file.slice(0, file.size, shownType(ref))), null)
}

function hold(key: string, blob: Promise<Blob>, watchers: Entry['watchers']): Promise<Blob> {
  const entry: Entry = { blob, bytes: 0, watchers }
  const mine = cache
  cache.set(key, entry)
  blob.then(
    ({ size }) => {
      watchers?.clear()
      entry.watchers = null
      // Let go of meanwhile, or of a sign-in that ended.
      if (cache !== mine || cache.get(key) !== entry) return
      entry.bytes = size
      held += size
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
  return blob
}
