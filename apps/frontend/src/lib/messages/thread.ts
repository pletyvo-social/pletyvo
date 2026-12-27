import type { StickerRef } from '../stickers'
import type { AccountRecord } from '@pletyvo/e2ee'
import { useEffect, useSyncExternalStore } from 'react'
import { ApiError } from '../api'
import { holdUpdates } from '../appUpdate'
import { ownKeysReplaced } from '../e2ee/account'
import {
  type ChatKeys,
  type Device,
  ForgedRecordError,
  KeysChangedError,
  OwnKeysReplacedError,
  type Readout,
  type ShownReaction,
  takenAsWritten,
} from '../e2ee/device'
import { onSignedOut, sessionGeneration } from '../session'
import {
  acceptConversation,
  block,
  type Conversation,
  conversationById,
  declineConversation,
  deleteMessage,
  markRead,
  messageReactions,
  messagesOf,
  type MessageReactionView,
  type MessageRow,
  unblock,
  unreactToMessage,
} from './api'
import { onMessageEvent } from './events'
import { type FileRef, makePreview, previewed, previewType, type SealedFile, sealAndUpload } from './files'
import { setPreview } from './previews'
import { refreshUnreadMessages } from './unread'

/*
 * One conversation as this device shows it: its rows, what each says once
 * decrypted, the person's own messages on their way, and whether the other
 * person's keys changed. Kept in memory per conversation while signed in,
 * so going back to a chat shows it at once while it's read again. Nothing
 * of it is ever stored.
 */

const PAGE = 30

/** What a row's reactions are, to know when they changed: read once per change. */
const signatureOf = (reactions: MessageReactionView[]) => reactions.map((r) => `${r.actorUri} ${r.keyId} ${r.ciphertext}`).join('\n')

/** A message of the person's own, still on its way, or refused. */
export type Outgoing = {
  clientId: string
  text: string
  sticker?: StickerRef
  files: File[]
  /** Uploaded already: a retry doesn't upload them again. */
  sealed: SealedFile[] | null
  state: 'sending' | 'failed'
  /** How far the files' upload got, 0 to 1. */
  progress: number | null
  error: unknown
  startedAt: string
}

export type Shown =
  /** `reactions`: what the row's reactions say on this device, the person's own pick at once. */
  | { kind: 'row'; id: string; row: MessageRow; readout: Readout; reactions: ShownReaction[] }
  | { kind: 'outgoing'; id: string; outgoing: Outgoing }

export type ThreadState = {
  conversation: Conversation | null
  status: 'loading' | 'ready' | 'failed'
  error: unknown
  /** Oldest first: what was read, then what's on its way. */
  messages: Shown[]
  hasOlder: boolean
  olderStatus: 'idle' | 'loading' | 'failed'
  /** The newest page is being read again (a person on another server: up to 5 s). */
  refreshing: boolean
  /** The other person's keys changed: nothing is sent until the person accepts. */
  changed: AccountRecord | null
  /** Looking up the other person's keys failed: why. */
  recordError: unknown
}

const INITIAL: ThreadState = {
  conversation: null,
  status: 'loading',
  error: null,
  messages: [],
  hasOlder: false,
  olderStatus: 'idle',
  refreshing: false,
  changed: null,
  recordError: null,
}

export class Thread {
  readonly id: string
  readonly device: Device
  private state: ThreadState = INITIAL
  private readonly listeners = new Set<() => void>()
  private readonly rows = new Map<string, MessageRow>()
  private readonly readouts = new Map<string, Readout>()
  private readonly outgoing = new Map<string, Outgoing>()
  /**
   * What each row's reactions said when last read: `complete` once every
   * one's key was here (one under a key still to come is read again).
   */
  private readonly reactionReads = new Map<string, { signature: string; shown: ShownReaction[]; complete: boolean }>()
  /** The person's own pick, shown until the server answers; `turn` tells the latest. */
  private readonly picks = new Map<string, { emoji: string | null; turn: number }>()
  private pickTurn = 0
  /**
   * Each message's newest request for its reactions (a read or a change):
   * the answer of one started before it says less, and is not kept.
   */
  private readonly reactionTickets = new Map<string, number>()
  private reactionTicket = 0
  /** Each message's changes, one at a time: the last the person picked is the last the server takes. */
  private readonly reactionWrites = new Map<string, Promise<unknown>>()
  /** Events may have been missed (the stream was away): the next opening reads the older rows again. */
  private olderStale = false
  private keys: ChatKeys | null = null
  private loaded = false
  private readUpTo: string | null = null
  /**
   * The newest message read from the server's pages. The person's own,
   * shown as sent, is not: one of theirs stored just before it may not be
   * here yet, and is read after this.
   */
  private pagedUpTo: string | null = null
  /**
   * The oldest message read from the server's pages: older pages start
   * there, though what was read since may all be past its time and gone.
   */
  private pagedFrom: string | null = null
  private opening: Promise<void> | null = null
  /** Wakes the thread when the next shown message's time is up. */
  private expiryTimer: ReturnType<typeof setTimeout> | null = null
  /** The sign-in it is of: what it reads after a sign-out is shown nowhere. */
  private readonly session = sessionGeneration()
  /** No longer used: what it reads after is shown nowhere either. */
  private disposed = false

  constructor(id: string, device: Device) {
    this.id = id
    this.device = device
  }

  snapshot = (): ThreadState => this.state

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private set(change: Partial<ThreadState>) {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }

  /**
   * Lets go of rows whose time is up (the server deletes them within a
   * minute, and pages no longer bring them), and sets a timer for the
   * next one to go.
   */
  private dropExpired() {
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer)
    this.expiryTimer = null
    const now = Date.now()
    let next = Infinity
    for (const row of [...this.rows.values()]) {
      if (row.expiresAt === null) continue
      const at = Date.parse(row.expiresAt)
      if (at <= now) {
        this.rows.delete(row.id)
        this.readouts.delete(row.id)
        this.reactionReads.delete(row.id)
      } else next = Math.min(next, at)
    }
    // Timers wait at most about 24.8 days: a longer one wakes early and sets the next.
    if (next !== Infinity) this.expiryTimer = setTimeout(() => this.publish(), Math.min(next - now, 2 ** 31 - 1))
  }

  /** Lets the thread go (a sign-out, its device replaced): its timer would keep it in memory for days. */
  dispose() {
    this.disposed = true
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer)
    this.expiryTimer = null
  }

  /** Rebuilds `messages` from the rows and what's on its way. */
  private publish(change: Partial<ThreadState> = {}) {
    if (this.disposed || this.session !== sessionGeneration()) return
    this.dropExpired()
    const rows = [...this.rows.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
    const messages: Shown[] = rows.map((row) => ({
      kind: 'row',
      id: row.id,
      row,
      readout: this.readouts.get(row.id) ?? { status: 'waiting' },
      reactions: this.reactionsShown(row.id),
    }))
    for (const outgoing of [...this.outgoing.values()].sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1)))
      messages.push({ kind: 'outgoing', id: `outgoing:${outgoing.clientId}`, outgoing })
    this.set({ ...change, messages })
    askWhileUndelivered()
    const newest = rows.at(-1)
    if (newest) {
      const readout = this.readouts.get(newest.id)
      if (readout) setPreview(this.id, { messageId: newest.id, mine: newest.mine, readout, files: newest.attachments.length, expiresAt: newest.expiresAt })
    }
  }

  /** A row's reactions as read, with the person's own pick on its way in place of theirs. */
  private reactionsShown(messageId: string): ShownReaction[] {
    const shown = this.reactionReads.get(messageId)?.shown ?? []
    const pick = this.picks.get(messageId)
    if (!pick) return shown
    const others = shown.filter((reaction) => !reaction.mine)
    return pick.emoji ? [...others, { emoji: pick.emoji, mine: true }] : others
  }

  /** Whether a message of the person's own is on its way, or was refused. */
  hasUndelivered(): boolean {
    return this.outgoing.size > 0
  }

  private get conversation(): Conversation {
    if (!this.state.conversation) throw new Error('The conversation is not read yet')
    return this.state.conversation
  }

  /**
   * Keeps `row` as the server has it now. One its sender took back since
   * this device read it says nothing any more: the event that tells of it
   * may never have come (no stream at the time).
   */
  private take(row: MessageRow) {
    this.rows.set(row.id, row)
    if (row.ciphertext === null || row.deletedAt !== null) this.readouts.set(row.id, { status: 'deleted' })
  }

  /** Reads the conversation, the other person's keys, the newest page and its chat keys. */
  open(): Promise<void> {
    this.opening ??= this.load().finally(() => {
      this.opening = null
    })
    return this.opening
  }

  private async load(): Promise<void> {
    this.set({ refreshing: true, error: null })
    try {
      const conversation = await conversationById(this.id)
      this.set({ conversation })
      // Read every time a chat opens: how a device notices someone started over.
      await this.lookUpOther(conversation)
      const page = await messagesOf(this.id, { limit: PAGE })
      // The page caught up with their server after the conversation was
      // read: a change of retention it brought isn't in it yet.
      const retentionChanged = page.items.some((row) => row.retention !== null && !this.rows.has(row.id))
      const kept = [...this.rows.keys()].sort().at(-1)
      const oldest = page.items.map((row) => row.id).sort()[0]
      // More came meanwhile than a page holds: what was kept would show
      // with a gap before the page. It starts over from the page, and the
      // rest is paged as older.
      const gap = page.hasMore && kept !== undefined && oldest !== undefined && oldest > kept
      if (gap) {
        this.rows.clear()
        this.readouts.clear()
        this.reactionReads.clear()
        this.pagedUpTo = null
        this.pagedFrom = null
      }
      for (const row of page.items) this.take(row)
      // Rows held from before the newest page: what changed of them while
      // the stream was away, reactions above all, has no event to come.
      if (this.olderStale && !gap) {
        let before = oldest
        while (before && this.pagedFrom !== null && before > this.pagedFrom) {
          const older = await messagesOf(this.id, { before, limit: PAGE })
          for (const row of older.items) this.take(row)
          before = older.items.map((row) => row.id).sort()[0]
          if (!older.hasMore) break
        }
      }
      this.olderStale = false
      const newestPaged = page.items.map((row) => row.id).sort().at(-1)
      if (newestPaged && (this.pagedUpTo === null || newestPaged > this.pagedUpTo)) this.pagedUpTo = newestPaged
      if (oldest && (this.pagedFrom === null || oldest < this.pagedFrom)) this.pagedFrom = oldest
      if (!this.loaded || gap) this.set({ hasOlder: page.hasMore })
      this.loaded = true
      if (retentionChanged) void this.refreshConversation()
      // After the messages: a page may bring keys that weren't here a moment ago.
      await this.readAll(true)
      this.publish({ status: 'ready', refreshing: false })
    } catch (error) {
      this.set({ refreshing: false, ...(this.loaded ? {} : { status: 'failed', error }) })
    }
  }

  private async lookUpOther(conversation: Conversation) {
    const handle = conversation.with.handle
    if (!handle) return
    try {
      const { record, standing } = await this.device.lookup(handle, conversation.with.url)
      this.set({ changed: standing === 'changed' ? record : null, recordError: null })
    } catch (error) {
      this.set({ recordError: error instanceof ForgedRecordError ? error : error instanceof ApiError ? error : null })
    }
  }

  /**
   * Asks for the chat keys (with `fresh`, or when a row or a new reaction
   * needs one) and decrypts what isn't yet: messages, then reactions.
   */
  private async readAll(fresh: boolean) {
    const unread = [...this.rows.values()].filter((row) => {
      const readout = this.readouts.get(row.id)
      return !readout || readout.status === 'waiting' || readout.status === 'unverified'
    })
    const changedReactions = [...this.rows.values()].filter((row) => this.reactionReads.get(row.id)?.signature !== signatureOf(row.reactions))
    if (unread.length === 0 && changedReactions.length === 0 && !fresh) return
    const needsKey = (keyId: string) => !this.keys!.keys.has(keyId)
    const refetch =
      fresh ||
      !this.keys ||
      unread.some((row) => needsKey(row.keyId)) ||
      changedReactions.some((row) => row.reactions.some((reaction) => needsKey(reaction.keyId)))
    if (refetch) {
      this.keys = await this.device.chatKeys(this.conversation)
      if (this.keys.changed && !this.state.changed) this.set({ changed: this.keys.changed })
    }
    const keys = this.keys!
    for (const row of unread) {
      const readout = await this.device.read(this.conversation, row, keys)
      // Taken back, or read again, meanwhile: what it says now stands.
      if (this.rows.get(row.id) === row) this.readouts.set(row.id, readout)
    }
    for (const row of [...this.rows.values()]) {
      const signature = signatureOf(row.reactions)
      const known = this.reactionReads.get(row.id)
      // Read again only when they changed, or keys came that some waited for.
      if (known && known.signature === signature && (known.complete || !refetch)) continue
      const shown = row.reactions.length ? await this.device.readReactions(this.conversation, row, keys) : []
      const complete = row.reactions.every((reaction) => keys.keys.has(reaction.keyId))
      if (this.rows.get(row.id) === row) this.reactionReads.set(row.id, { signature, shown, complete })
    }
  }

  /** The page before the oldest read, shown or past its time. */
  async loadOlder(): Promise<void> {
    const oldest = this.pagedFrom
    if (!oldest || this.state.olderStatus === 'loading') return
    this.set({ olderStatus: 'loading' })
    try {
      const page = await messagesOf(this.id, { before: oldest, limit: PAGE })
      for (const row of page.items) this.take(row)
      const older = page.items.map((row) => row.id).sort()[0]
      if (older && (this.pagedFrom === null || older < this.pagedFrom)) this.pagedFrom = older
      await this.readAll(false)
      this.publish({ hasOlder: page.hasMore, olderStatus: 'idle' })
    } catch {
      this.set({ olderStatus: 'failed' })
    }
  }

  /** What came after the newest shown (a live event, a poll, the tab back in view). */
  async loadNewer(): Promise<void> {
    if (!this.loaded) return this.open()
    let after = this.pagedUpTo ?? [...this.rows.keys()].sort().at(-1)
    if (!after) return this.open()
    try {
      let retentionChanged = false
      for (;;) {
        const page = await messagesOf(this.id, { after, limit: PAGE })
        for (const row of page.items) {
          if (row.retention !== null && !this.rows.has(row.id)) retentionChanged = true
          this.take(row)
        }
        after = page.items.at(-1)?.id ?? after
        this.pagedUpTo = after
        if (!page.hasMore || page.items.length === 0) break
      }
      // A change of retention (theirs, or one from another device) has no
      // event of its own: the chat menu would offer the old value.
      if (retentionChanged) void this.refreshConversation()
      await this.readAll(false)
      this.publish()
    } catch {
      // The next event or poll tries again.
    }
  }

  /** A `chat_key` event, or a while later: keys that messages wait for may have come. */
  async keysCame(): Promise<void> {
    if (!this.loaded) return
    try {
      await this.readAll(true)
      this.publish()
    } catch {
      // Tried again on the next event.
    }
  }

  /** The conversation's state changed (accepted, a request): read it again. */
  async refreshConversation(): Promise<void> {
    try {
      this.set({ conversation: await conversationById(this.id) })
    } catch {
      // Kept as it was.
    }
  }

  messageDeleted(messageId: string): void {
    const row = this.rows.get(messageId)
    if (!row) return
    this.rows.set(messageId, { ...row, ciphertext: null, deletedAt: new Date().toISOString() })
    this.readouts.set(messageId, { status: 'deleted' })
    this.publish()
  }

  /** Keeps `reactions` as a message's now, and reads them. */
  private async reactionsAre(messageId: string, reactions: MessageReactionView[]) {
    const row = this.rows.get(messageId)
    if (!row) return
    this.rows.set(messageId, { ...row, reactions })
    // Kept though a key can't be read now: the next read tries again.
    await this.readAll(false).catch(() => undefined)
  }

  /** A `message_reaction` event: that message's reactions only are read again. */
  async reactionsCame(messageId: string): Promise<void> {
    if (!this.loaded || !this.rows.has(messageId)) return
    const ticket = this.reactionTicketFor(messageId)
    try {
      const { items } = await messageReactions(this.id, messageId)
      if (this.reactionTickets.get(messageId) !== ticket) return
      await this.reactionsAre(messageId, items)
      this.publish()
    } catch {
      // The next event, or reading the chat again, brings them.
    }
  }

  /**
   * Reacts to a message with `emoji`, sealed on this device, or takes the
   * person's reaction back (null, or the emoji they gave already). Shown
   * at once; refused, it goes back, and this throws what was refused.
   */
  async react(messageId: string, emoji: string | null): Promise<void> {
    const row = this.rows.get(messageId)
    if (!row) return
    const current = this.reactionsShown(messageId).find((reaction) => reaction.mine)?.emoji ?? null
    const wanted = emoji === current ? null : emoji
    const turn = ++this.pickTurn
    const latest = () => this.picks.get(messageId)?.turn === turn
    this.picks.set(messageId, { emoji: wanted, turn })
    this.publish()
    // After the changes picked before it: sealing one waits for the chat
    // keys, and a taking back sent meanwhile would reach the server first.
    const send = async () => {
      const ticket = this.reactionTicketFor(messageId)
      const now = this.rows.get(messageId) ?? row
      const { items } = wanted ? await this.device.react(this.conversation, now, wanted) : await unreactToMessage(this.id, messageId)
      // What the server keeps now, though a later pick shows over it until its own answer.
      if (this.reactionTickets.get(messageId) === ticket) await this.reactionsAre(messageId, items)
    }
    const before = this.reactionWrites.get(messageId)
    const write = before ? before.catch(() => undefined).then(send) : send()
    this.reactionWrites.set(messageId, write)
    try {
      await write
      if (latest()) this.picks.delete(messageId)
      this.publish()
    } catch (error) {
      if (latest()) {
        this.picks.delete(messageId)
        this.publish()
      }
      if (error instanceof KeysChangedError) this.set({ changed: error.record })
      if (error instanceof OwnKeysReplacedError) ownKeysReplaced()
      throw error
    } finally {
      if (this.reactionWrites.get(messageId) === write) this.reactionWrites.delete(messageId)
    }
  }

  private reactionTicketFor(messageId: string): number {
    const ticket = ++this.reactionTicket
    this.reactionTickets.set(messageId, ticket)
    return ticket
  }

  /** The stream was away: events may have been missed, older rows' among them. */
  missedEvents(): void {
    this.olderStale = true
  }

  /** Marks read up to the newest row, if it is newer than what was marked. */
  async markRead(): Promise<void> {
    const conversation = this.state.conversation
    const newest = [...this.rows.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).at(-1)
    if (!conversation || !newest || (this.readUpTo !== null && this.readUpTo >= newest.id)) return
    const before = this.readUpTo
    // Nothing of theirs is unread: there's nothing to tell the server, and
    // the mark stays where the server has it. One of theirs stored just
    // before the person's own may come after it, and is marked then.
    const theirsSince = [...this.rows.values()].some((row) => !row.mine && (before === null || row.id > before))
    if (newest.mine && conversation.unreadCount === 0 && !theirsSince) return
    this.readUpTo = newest.id
    try {
      await markRead(this.id, newest.id)
      const current = this.state.conversation
      if (current && current.unreadCount !== 0) this.set({ conversation: { ...current, unreadCount: 0 } })
      void refreshUnreadMessages()
    } catch {
      this.readUpTo = before
    }
  }

  /** Sends `text` with `files`: shown at once, on its way until the server takes it. */
  send(text: string, files: File[], sticker?: StickerRef): void {
    if (sticker && (text || files.length)) return
    const outgoing: Outgoing = {
      clientId: crypto.randomUUID(),
      ...(sticker && { sticker }),
      text,
      files,
      sealed: null,
      state: 'sending',
      progress: files.length > 0 ? 0 : null,
      error: null,
      startedAt: new Date().toISOString(),
    }
    this.outgoing.set(outgoing.clientId, outgoing)
    this.publish()
    void this.deliver(outgoing.clientId)
  }

  /** Sends a refused message again, with the same client id: the server takes it once. */
  retry(clientId: string): void {
    const outgoing = this.outgoing.get(clientId)
    if (!outgoing || outgoing.state === 'sending') return
    this.update(clientId, { state: 'sending', error: null })
    void this.deliver(clientId)
  }

  discard(clientId: string): void {
    if (this.outgoing.get(clientId)?.state !== 'failed') return
    this.outgoing.delete(clientId)
    this.publish()
  }

  private update(clientId: string, change: Partial<Outgoing>) {
    const outgoing = this.outgoing.get(clientId)
    if (!outgoing) return
    this.outgoing.set(clientId, { ...outgoing, ...change })
    this.publish()
  }

  private async uploadAll(clientId: string, files: File[]): Promise<SealedFile[]> {
    const withPreview = previewed(files)
    // Each file counts twice as much as its preview in the progress shown.
    const weights = files.map((file, i) => file.size + (withPreview[i] ? 1 : 0))
    const total = weights.reduce((a, b) => a + b, 0) || 1
    let done = 0
    const sealed: SealedFile[] = []
    for (const [i, file] of files.entries()) {
      const main = await sealAndUpload(
        this.id,
        file,
        { name: file.name, type: file.type || 'application/octet-stream' },
        { onProgress: (fraction) => this.update(clientId, { progress: (done + fraction * file.size) / total }) },
      )
      sealed.push(main)
      done += file.size
      if (withPreview[i]) {
        const preview = await makePreview(file)
        if (preview) sealed.push(await sealAndUpload(this.id, preview, { name: file.name, type: previewType(main.ref.id) }))
      }
      this.update(clientId, { progress: done / total })
    }
    return sealed
  }

  private async deliver(clientId: string): Promise<void> {
    const outgoing = this.outgoing.get(clientId)
    if (!outgoing) return
    const attempt = async (uploaded: SealedFile[] | null) => {
      let sealed = uploaded
      if (!sealed && outgoing.files.length > 0) {
        sealed = await this.uploadAll(clientId, outgoing.files)
        this.update(clientId, { sealed, progress: 1 })
      }
      const files: FileRef[] = sealed?.map((file) => file.ref) ?? []
      return this.device.send(this.conversation, {
        ...(outgoing.sticker && { sticker: outgoing.sticker }),
        text: outgoing.text,
        files,
        attachmentIds: sealed?.map((file) => file.id) ?? [],
        clientId,
      })
    }
    try {
      let sent: Awaited<ReturnType<typeof attempt>>
      try {
        sent = await attempt(outgoing.sealed)
      } catch (error) {
        // Uploads no message took are deleted after a day: a retry that
        // late finds them gone, and uploads the files again.
        if (!outgoing.sealed || !(error instanceof ApiError && error.code === 'ATTACHMENT_INVALID')) throw error
        this.update(clientId, { sealed: null, progress: 0 })
        sent = await attempt(null)
      }
      const { row, payload } = sent
      this.outgoing.delete(clientId)
      // A retry may answer it taken back already, from another tab.
      this.take(row)
      // Not as written (a retention beside a text): read as any row is, and unreadable.
      if (!takenAsWritten(row, payload)) await this.readAll(false).catch(() => undefined)
      else if (row.ciphertext !== null && row.deletedAt === null) this.readouts.set(row.id, { status: 'ok', payload })
      this.publish()
      // Writing back to a request accepts it.
      if (this.state.conversation && this.state.conversation.state !== 'accepted' && this.state.conversation.state !== 'request_sent')
        void this.refreshConversation()
    } catch (error) {
      if (error instanceof KeysChangedError) this.set({ changed: error.record })
      if (error instanceof OwnKeysReplacedError) ownKeysReplaced()
      this.update(clientId, { state: 'failed', error })
    }
  }

  /** The person accepts the other person's new keys: marked, then what waited goes on. */
  async acceptChangedKeys(): Promise<void> {
    const { changed, conversation } = this.state
    if (!changed || !conversation?.with.handle) return
    await this.device.trust(conversation.with.handle, changed)
    this.set({ changed: null })
    await this.keysCame()
    for (const outgoing of this.outgoing.values()) if (outgoing.error instanceof KeysChangedError) this.retry(outgoing.clientId)
  }

  /**
   * Changes how long the chat keeps messages (`value`: `0`, `<n>m` or
   * `<n>d`), with a message that tells the other person. Throws what the
   * send threw, for the person to see.
   */
  async setRetention(value: string): Promise<void> {
    let sent: Awaited<ReturnType<Device['sendRetention']>>
    try {
      sent = await this.device.sendRetention(this.conversation, { value, clientId: crypto.randomUUID() })
    } catch (error) {
      if (error instanceof KeysChangedError) this.set({ changed: error.record })
      if (error instanceof OwnKeysReplacedError) ownKeysReplaced()
      throw error
    }
    const { row, payload } = sent
    this.take(row)
    if (row.retention !== null && takenAsWritten(row, payload)) {
      if (row.ciphertext !== null && row.deletedAt === null) this.readouts.set(row.id, { status: 'ok', payload })
      // Kept though reading the conversation again below fails.
      this.set({ conversation: { ...this.conversation, messageRetention: row.retention } })
    } else {
      // Not the value sent: read as any row is, and unreadable.
      await this.readAll(false).catch(() => undefined)
    }
    this.publish()
    await this.refreshConversation()
  }

  /** The sender deletes a message, for both people. */
  async remove(messageId: string): Promise<void> {
    await deleteMessage(this.id, messageId)
    this.messageDeleted(messageId)
  }

  async accept(): Promise<void> {
    this.set({ conversation: await acceptConversation(this.id) })
    void refreshUnreadMessages()
  }

  async decline(): Promise<void> {
    await declineConversation(this.id)
    await this.refreshConversation()
    void refreshUnreadMessages()
  }

  async setBlocked(blocked: boolean): Promise<void> {
    const handle = this.conversation.with.handle
    if (!handle) return
    await (blocked ? block(handle) : unblock(handle))
    this.set({ conversation: { ...this.conversation, blockedByMe: blocked } })
    void this.refreshConversation()
    void refreshUnreadMessages()
  }
}

let threads = new Map<string, Thread>()

onSignedOut(() => {
  for (const thread of threads.values()) thread.dispose()
  threads = new Map()
  askWhileUndelivered()
})

/*
 * A message not delivered yet is in this page's memory only, never stored
 * (a copy on the disk wouldn't be encrypted). So closing or reloading the
 * page asks first while there is one, and the app doesn't reload by itself
 * for a new version. The browser shows the question, in its own words.
 */
const undelivered = () => [...threads.values()].some((thread) => thread.hasUndelivered())
const askFirst = (event: BeforeUnloadEvent) => event.preventDefault()
let asking = false

/** Listens only while there is something to lose: browsers keep a page with such a listener out of their back cache. */
function askWhileUndelivered(): void {
  const ask = undelivered()
  if (ask === asking) return
  asking = ask
  if (ask) window.addEventListener('beforeunload', askFirst)
  else window.removeEventListener('beforeunload', askFirst)
}

holdUpdates(undelivered)

/** The thread of conversation `id` on `device`: the same one while the device is. */
export function threadOf(id: string, device: Device): Thread {
  const known = threads.get(id)
  if (known && known.device === device) return known
  known?.dispose()
  const thread = new Thread(id, device)
  threads.set(id, thread)
  askWhileUndelivered()
  return thread
}

onMessageEvent((event) => {
  if (event.event === 'resync') {
    // The chat on screen is read again, its newest page with it: a message
    // taken back while there was no stream is emptied, and the older rows
    // it holds are read again for what changed of them (reactions). The
    // others ask for what is new, and are read again when they are opened.
    for (const thread of threads.values()) {
      thread.missedEvents()
      void (thread.id === shownConversation ? thread.open() : thread.loadNewer())
    }
    return
  }
  const thread = threads.get(event.conversationId)
  if (!thread) return
  if (event.event === 'message') void thread.loadNewer()
  else if (event.event === 'message_deleted') thread.messageDeleted(event.messageId)
  else if (event.event === 'message_reaction') void thread.reactionsCame(event.messageId)
  else if (event.event === 'chat_key') void thread.keysCame()
  else if (event.event === 'chat_accepted' || event.event === 'chat_request') void thread.refreshConversation()
})

/** How often a chat with someone on another server asks for what it may have missed. */
export const REMOTE_POLL_MS = 60_000
/** How often messages that wait for their key ask for it again. */
const KEY_RETRY_MS = 30_000

/** The thread's state, kept live while shown: read on open, polled for a person elsewhere. */
export function useThread(thread: Thread, remote: boolean): ThreadState {
  const state = useSyncExternalStore(thread.subscribe, thread.snapshot, thread.snapshot)
  useEffect(() => {
    void thread.open()
    const visible = () => document.visibilityState === 'visible'
    // Their server holds what it couldn't deliver for a while: asking is what brings it.
    const poll = remote ? setInterval(() => visible() && void thread.loadNewer(), REMOTE_POLL_MS) : undefined
    const keys = setInterval(() => {
      if (visible() && thread.snapshot().messages.some((m) => m.kind === 'row' && m.readout.status === 'waiting')) void thread.keysCame()
    }, KEY_RETRY_MS)
    const onVisible = () => {
      if (visible()) void thread.loadNewer()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(poll)
      clearInterval(keys)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [thread, remote])
  return state
}

/** The conversation on screen, if any: its pushes aren't shown while the tab is in view. */
let shownConversation: string | null = null

export function setShownConversation(id: string | null): void {
  shownConversation = id
}

/** Whether conversation `id` is open in this tab, and the tab is in view. */
export function isConversationShown(id: string): boolean {
  return shownConversation === id && document.visibilityState === 'visible'
}
