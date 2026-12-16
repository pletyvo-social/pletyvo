import type { AttachmentRef } from '@pletyvo/e2ee'
import { onSignedOut } from '../session'
import type { MessageAttachment } from './api'
import { downloadAttachment } from './files'

/*
 * Files of messages already downloaded and decrypted, in memory for as long
 * as the person stays signed in: a picture scrolled past and back isn't
 * fetched again. Never stored.
 */

let cache = new Map<string, Promise<Blob>>()

onSignedOut(() => {
  cache = new Map()
})

export function attachmentBlob(conversationId: string, attachment: MessageAttachment, ref: AttachmentRef): Promise<Blob> {
  const key = `${conversationId}:${attachment.id}`
  const known = cache.get(key)
  if (known) return known
  const blob = downloadAttachment(conversationId, attachment, ref)
  cache.set(key, blob)
  // A failure is tried again next time.
  blob.catch(() => cache.delete(key))
  return blob
}
