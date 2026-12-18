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

export type Preview = { messageId: string; mine: boolean; readout: Readout; files: number; expiresAt: string | null }

let previews = new Map<string, Preview>()
const listeners = new Set<() => void>()
const queue: { conversation: Conversation; device: Device }[] = []
let running = false
/** Read again when next wanted, though the newest message is the same: the stream was down. */
let stale = new Set<string>()
/** What each preview was last wanted with, to read it again once its message is past its time. */
const wanted = new Map<string, { conversation: Conversation; device: Device }>()
/** Wakes the list when the next shown message's time is up. */
let expiryTimer: ReturnType<typeof setTimeout> | null = null
/** How far back to look for a message still in time when the newest is past it (the server deletes within a minute). */
const LOOKBACK = 20
/** At most this many pages of `LOOKBACK`: past them the list shows the address, as for a chat with nothing in time. */
const LOOKBACK_PAGES = 5

const pastItsTime = (expiresAt: string | null, now = Date.now()) => expiresAt !== null && Date.parse(expiresAt) <= now

onSignedOut(() => {
  previews = new Map()
  queue.length = 0
  stale = new Set()
  wanted.clear()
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
  watchExpiry()
  for (const listener of listeners) listener()
}

/**
 * Sets a timer for the next preview past its time. Then it goes (the list
 * shows no text of a message gone for both people) and the newest message
 * still in time is read in its place.
 */
function watchExpiry() {
  if (expiryTimer !== null) clearTimeout(expiryTimer)
  expiryTimer = null
  const next = Math.min(...[...previews.values()].map((preview) => (preview.expiresAt === null ? Infinity : Date.parse(preview.expiresAt))))
  if (next === Infinity) return
  // Timers wait at most about 24.8 days: a longer one wakes early and sets the next.
  expiryTimer = setTimeout(dropExpired, Math.min(Math.max(next - Date.now(), 0), 2 ** 31 - 1))
}

function dropExpired() {
  expiryTimer = null
  const now = Date.now()
  let dropped = false
  for (const [conversationId, preview] of previews) {
    if (!pastItsTime(preview.expiresAt, now)) continue
    previews.delete(conversationId)
    dropped = true
    const again = wanted.get(conversationId)
    if (again && !queue.some((item) => item.conversation.id === conversationId)) queue.push(again)
  }
  publish()
  if (dropped) void drain()
}

/** The newest message of a conversation, as a thread read it. */
export function setPreview(conversationId: string, preview: Preview): void {
  const known = previews.get(conversationId)
  // One past its time gives way to an older message still in time.
  if (known && known.messageId > preview.messageId && !pastItsTime(known.expiresAt)) return
  if (known && known.messageId === preview.messageId && known.readout.status === preview.readout.status) return
  stale.delete(conversationId)
  previews.set(conversationId, preview)
  publish()
}

/** Reads the newest message of `conversation` if the preview isn't of it yet. */
export function wantPreview(conversation: Conversation, device: Device): void {
  if (!conversation.lastMessageId) return
  wanted.set(conversation.id, { conversation, device })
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
      const known = previews.get(conversation.id)
      try {
        let page = await messagesOf(conversation.id, { limit: 1 })
        // Past its time and not yet deleted: the newest still in time, a few pages back at most.
        if (page.items[0] && pastItsTime(page.items[0].expiresAt)) page = await messagesOf(conversation.id, { limit: LOOKBACK })
        let row = page.items.find((item) => !pastItsTime(item.expiresAt))
        for (let pages = 1; !row && page.hasMore && pages < LOOKBACK_PAGES; pages++) {
          const before = page.items.at(-1)?.id
          if (!before) break
          page = await messagesOf(conversation.id, { before, limit: LOOKBACK })
          row = page.items.find((item) => !pastItsTime(item.expiresAt))
        }
        if (!row) {
          // Not one a chat open meanwhile showed, newer than this read.
          if (asked === sessionGeneration() && previews.get(conversation.id) === known && previews.delete(conversation.id)) publish()
          continue
        }
        const keys = await device.chatKeys(conversation)
        const readout = await device.read(conversation, row, keys)
        // Signed out meanwhile: nothing of that account's is kept.
        if (asked !== sessionGeneration()) continue
        stale.delete(conversation.id)
        setPreview(conversation.id, { messageId: row.id, mine: row.mine, readout, files: row.attachments.length, expiresAt: row.expiresAt })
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
