import { useSyncExternalStore } from 'react'
import type { Device, Readout } from '../e2ee/device'
import { onSignedOut, sessionGeneration } from '../session'
import { type Conversation, messagesOf } from './api'
import { onMessageEvent } from './events'

/*
 * The line under each conversation in the list: its newest message as this
 * device reads it. Kept in memory only, never stored. Filled by an open
 * thread, and for the others by reading their newest message, one
 * conversation at a time.
 */

export type Preview = { messageId: string; mine: boolean; readout: Readout; files: number }

let previews = new Map<string, Preview>()
const listeners = new Set<() => void>()
const queue: { conversation: Conversation; device: Device }[] = []
let running = false
/** Read again when next wanted, though the newest message is the same: the stream was down. */
let stale = new Set<string>()

onSignedOut(() => {
  previews = new Map()
  queue.length = 0
  stale = new Set()
  publish()
})

onMessageEvent((event) => {
  if (event.event === 'message_deleted') {
    // Also with no chat open to say so.
    const known = previews.get(event.conversationId)
    if (known?.messageId === event.messageId) setPreview(event.conversationId, { ...known, readout: { status: 'deleted' } })
  } else if (event.event === 'resync') {
    // What was taken back while there was no stream keeps its id.
    stale = new Set(previews.keys())
  }
})

function publish() {
  previews = new Map(previews)
  for (const listener of listeners) listener()
}

/** The newest message of a conversation, as a thread read it. */
export function setPreview(conversationId: string, preview: Preview): void {
  const known = previews.get(conversationId)
  if (known && known.messageId > preview.messageId) return
  if (known && known.messageId === preview.messageId && known.readout.status === preview.readout.status) return
  stale.delete(conversationId)
  previews.set(conversationId, preview)
  publish()
}

/** Reads the newest message of `conversation` if the preview isn't of it yet. */
export function wantPreview(conversation: Conversation, device: Device): void {
  if (!conversation.lastMessageId) return
  const known = previews.get(conversation.id)
  if (known && known.messageId >= conversation.lastMessageId && !stale.has(conversation.id)) return
  if (queue.some((item) => item.conversation.id === conversation.id)) return
  queue.push({ conversation, device })
  void drain()
}

async function drain() {
  if (running) return
  running = true
  try {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { conversation, device } = next
      const asked = sessionGeneration()
      try {
        const page = await messagesOf(conversation.id, { limit: 1 })
        const row = page.items[0]
        if (!row) continue
        const keys = await device.chatKeys(conversation)
        const readout = await device.read(conversation, row, keys)
        // Signed out meanwhile: nothing of that account's is kept.
        if (asked !== sessionGeneration()) continue
        stale.delete(conversation.id)
        setPreview(conversation.id, { messageId: row.id, mine: row.mine, readout, files: row.attachments.length })
      } catch {
        // The list shows the address instead; the thread reads it when opened.
      }
    }
  } finally {
    running = false
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The previews as they are now (`usePreviews()` keeps a component up to date). */
export const previewsNow = () => previews

export function usePreviews(): Map<string, Preview> {
  return useSyncExternalStore(subscribe, previewsNow, previewsNow)
}
