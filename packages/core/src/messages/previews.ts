import { onSignedOut, sessionGeneration } from '@pletyvo/api-client/session'
import type { ActorSummary, Conversation, GroupChat, GroupEvent } from '@pletyvo/types'
import { createStore, useStore } from 'zustand'
import type { Device, Readout } from '../e2ee/device'
import type { GroupDevice } from '../e2ee/groupDevice'
import { messagesOf } from './api'
import type { ChatRow } from './chatThread'
import { onMessageEvent } from './events'
import { groupMessagesOf } from './groupApi'

/*
 * The line under each conversation in the list: its newest message as this
 * device reads it. Kept in memory only, never stored. Filled by an open
 * thread, and for the others by reading their newest message, one
 * conversation at a time.
 */

export type Preview = {
  messageId: string
  mine: boolean
  readout: Readout
  files: number
  expiresAt: string | null
  /** In a group: who it is of, or the line about the group it is. */
  group?: { sender: ActorSummary | null; event: GroupEvent | null; subject: ActorSummary | null }
}

type PageQuery = { before?: string; limit: number }
/** A chat whose line is wanted: how its messages are read. */
type Source = {
  id: string
  lastMessageId: string | null
  page: (query: PageQuery) => Promise<{ items: (ChatRow & { read: () => Promise<Pick<Preview, 'readout' | 'group'>> })[]; hasMore: boolean }>
}

/** By chat. */
const store = createStore<{ previews: ReadonlyMap<string, Preview> }>()(() => ({ previews: new Map() }))
const queue: Source[] = []
let running = false
/** Read again when next wanted, though the newest message is the same: the stream was down. */
let stale = new Set<string>()
/** What each preview was last wanted with, to read it again once its message is past its time. */
const wanted = new Map<string, Source>()
/** Wakes the list when the next shown message's time is up. */
let expiryTimer: ReturnType<typeof setTimeout> | null = null
/** How far back to look for a message still in time when the newest is past it (the server deletes within a minute). */
const LOOKBACK = 20
/** At most this many pages of `LOOKBACK`: past them the list shows the address, as for a chat with nothing in time. */
const LOOKBACK_PAGES = 5

const pastItsTime = (expiresAt: string | null, now = Date.now()) => expiresAt !== null && Date.parse(expiresAt) <= now

/** The previews as they are now (`usePreviews()` keeps a component up to date). */
export const previewsNow = () => store.getState().previews
export const usePreviews = (): ReadonlyMap<string, Preview> => useStore(store, previewsNow)

/** Changes them, and shows it. */
function change(by: (previews: Map<string, Preview>) => void) {
  const previews = new Map(previewsNow())
  by(previews)
  store.setState({ previews })
  watchExpiry()
}

onSignedOut(() => {
  queue.length = 0
  stale = new Set()
  wanted.clear()
  change((previews) => previews.clear())
})

onMessageEvent((event) => {
  if (event.event === 'message_deleted') {
    // Also with no chat open to say so.
    const known = previewsNow().get(event.conversationId)
    if (known?.messageId === event.messageId) setPreview(event.conversationId, { ...known, readout: { status: 'deleted' } })
  } else if (event.event === 'resync') {
    // What was taken back while there was no stream keeps its id.
    stale = new Set(previewsNow().keys())
  }
})

/**
 * Sets a timer for the next preview past its time. Then it goes (the list
 * shows no text of a message gone for both people) and the newest message
 * still in time is read in its place.
 */
function watchExpiry() {
  if (expiryTimer !== null) clearTimeout(expiryTimer)
  expiryTimer = null
  const next = Math.min(...[...previewsNow().values()].map((preview) => (preview.expiresAt === null ? Infinity : Date.parse(preview.expiresAt))))
  if (next === Infinity) return
  // Timers wait at most about 24.8 days: a longer one wakes early and sets the next.
  expiryTimer = setTimeout(dropExpired, Math.min(Math.max(next - Date.now(), 0), 2 ** 31 - 1))
}

function dropExpired() {
  expiryTimer = null
  const now = Date.now()
  const gone = [...previewsNow()].filter(([, preview]) => pastItsTime(preview.expiresAt, now)).map(([conversationId]) => conversationId)
  for (const conversationId of gone) {
    const again = wanted.get(conversationId)
    if (again && !queue.some((item) => item.id === conversationId)) queue.push(again)
  }
  change((previews) => gone.forEach((conversationId) => previews.delete(conversationId)))
  if (gone.length > 0) void drain()
}

/** The newest message of a conversation, as a thread read it. */
export function setPreview(conversationId: string, preview: Preview): void {
  const known = previewsNow().get(conversationId)
  // One past its time gives way to an older message still in time.
  if (known && known.messageId > preview.messageId && !pastItsTime(known.expiresAt)) return
  if (known && known.messageId === preview.messageId && known.readout.status === preview.readout.status) return
  stale.delete(conversationId)
  change((previews) => previews.set(conversationId, preview))
}

/** The person is out of the chat: nothing it said stays in the list, nor comes back from a read on its way. */
export function dropPreview(conversationId: string): void {
  wanted.delete(conversationId)
  stale.delete(conversationId)
  const waiting = queue.findIndex((item) => item.id === conversationId)
  if (waiting !== -1) queue.splice(waiting, 1)
  if (previewsNow().has(conversationId)) change((previews) => previews.delete(conversationId))
}

/** Reads the newest message of `conversation` if the preview isn't of it yet. */
export function wantPreview(conversation: Conversation, device: Device): void {
  want({
    id: conversation.id,
    lastMessageId: conversation.lastMessageId,
    page: async (query) => {
      const { items, hasMore } = await messagesOf(conversation.id, query)
      const read = async (row: (typeof items)[number]) => ({ readout: await device.read(conversation, row, await device.chatKeys(conversation)) })
      return { items: items.map((row) => ({ ...row, read: () => read(row) })), hasMore }
    },
  })
}

/** The same, for a group this person is in. */
export function wantGroupPreview(chat: GroupChat, device: GroupDevice): void {
  want({
    id: chat.id,
    lastMessageId: chat.lastMessageId,
    page: async (query) => {
      const { items, hasMore, people } = await groupMessagesOf(chat.id, query)
      const personOf = (uri: string | null) => people.find((one) => one.url === uri) ?? null
      const read = async (row: (typeof items)[number]) => ({
        readout: row.event
          ? { status: 'line' as const, proven: await device.proven(chat, row) }
          : await device.read(chat, row, await device.keysFor(chat, [row])),
        group: { sender: personOf(row.senderUri), event: row.event, subject: personOf(row.event?.subjectUri ?? null) },
      })
      return { items: items.map((row) => ({ ...row, read: () => read(row) })), hasMore }
    },
  })
}

function want(source: Source): void {
  const { id, lastMessageId } = source
  if (!lastMessageId) return
  wanted.set(id, source)
  const known = previewsNow().get(id)
  if (known && known.messageId >= lastMessageId && !stale.has(id)) return
  if (queue.some((item) => item.id === id)) return
  queue.push(source)
  void drain()
}

async function drain() {
  if (running) return
  running = true
  try {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { id } = next
      const asked = sessionGeneration()
      const known = previewsNow().get(id)
      try {
        let page = await next.page({ limit: 1 })
        // Past its time and not yet deleted: the newest still in time, a few pages back at most.
        if (page.items[0] && pastItsTime(page.items[0].expiresAt)) page = await next.page({ limit: LOOKBACK })
        let row = page.items.find((item) => !pastItsTime(item.expiresAt))
        for (let pages = 1; !row && page.hasMore && pages < LOOKBACK_PAGES; pages++) {
          const before = page.items.at(-1)?.id
          if (!before) break
          page = await next.page({ before, limit: LOOKBACK })
          row = page.items.find((item) => !pastItsTime(item.expiresAt))
        }
        if (!row) {
          // Not one a chat open meanwhile showed, newer than this read.
          if (asked === sessionGeneration() && known && previewsNow().get(id) === known) change((previews) => previews.delete(id))
          continue
        }
        const read = await row.read()
        // Signed out meanwhile, or out of the chat: nothing of it is kept.
        if (asked !== sessionGeneration() || !wanted.has(id)) continue
        stale.delete(id)
        setPreview(id, { messageId: row.id, mine: row.mine, files: row.attachments.length, expiresAt: row.expiresAt, ...read })
      } catch {
        // The list shows the address instead; the thread reads it when opened.
      }
    }
  } finally {
    running = false
  }
}
