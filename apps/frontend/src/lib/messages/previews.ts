import { useSyncExternalStore } from 'react'
import type { Device, Readout } from '../e2ee/device'
import { onSignedOut } from '../session'
import { type Conversation, messagesOf } from './api'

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

onSignedOut(() => {
  previews = new Map()
  queue.length = 0
  publish()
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
  previews.set(conversationId, preview)
  publish()
}

/** Reads the newest message of `conversation` if the preview isn't of it yet. */
export function wantPreview(conversation: Conversation, device: Device): void {
  if (!conversation.lastMessageId) return
  const known = previews.get(conversation.id)
  if (known && known.messageId >= conversation.lastMessageId) return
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
      try {
        const page = await messagesOf(conversation.id, { limit: 1 })
        const row = page.items[0]
        if (!row) continue
        const keys = await device.chatKeys(conversation)
        const readout = await device.read(conversation, row, keys)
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

const now = () => previews

export function usePreviews(): Map<string, Preview> {
  return useSyncExternalStore(subscribe, now, now)
}
