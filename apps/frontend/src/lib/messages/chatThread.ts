import type { MessagePayload } from '@pletyvo/e2ee'
import type { MessageReactionList, MessageReactionView, MessageRow } from '@pletyvo/types'
import { useEffect } from 'react'
import { createStore, type StoreApi, useStore } from 'zustand'
import { ApiError } from '../api'
import { holdUpdates } from '../appUpdate'
import type { Readout, ShownReaction } from '../e2ee/device'
import { takenAsWritten } from '../e2ee/device'
import { onSignedOut, sessionGeneration } from '../session'
import type { StickerRef } from '../stickers'
import { onMessageEvent } from './events'
import { keepAttachment } from './attachmentCache'
import { makePreview, previewed, previewType, type SealedFile, sealAndUpload } from './files'
import { dropPreview, type Preview, setPreview } from './previews'
import { refreshUnreadMessages } from './unread'
import { isVideo, prepareVideo } from './video'

/*
 * One chat as this device shows it, with one person (./thread.ts) or a
 * group (./groupThread.ts): its rows, what each says once decrypted, and
 * the person's own messages on their way. Kept in memory per chat while
 * signed in, so going back to one shows it at once while it's read again.
 * Nothing of it is ever stored.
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
  /** How far the files got, 0 to 1: videos made ready, then all of them uploaded. */
  progress: number | null
  error: unknown
  startedAt: string
}

/** A row of a chat: a group's has lines about it too, with no key and no client id. */
export type ChatRow = Omit<MessageRow, 'clientId' | 'keyId'> & { clientId: string | null; keyId: string | null }

export type Shown<R extends ChatRow = ChatRow> =
  /** `reactions`: what the row's reactions say on this device, the person's own pick at once. */
  | { kind: 'row'; id: string; row: R; readout: Readout; reactions: ShownReaction[] }
  | { kind: 'outgoing'; id: string; outgoing: Outgoing }

/** What a thread needs to know of its chat. */
type Chat = { unreadCount: number }

export type ChatState<C, R extends ChatRow> = {
  conversation: C | null
  status: 'loading' | 'ready' | 'failed'
  error: unknown
  /** Oldest first: what was read, then what's on its way. */
  messages: Shown<R>[]
  hasOlder: boolean
  olderStatus: 'idle' | 'loading' | 'failed'
  /** The newest page is being read again (a person on another server: up to 5 s). */
  refreshing: boolean
}

type PageQuery = { before?: string; after?: string; limit?: number }

/** What a refused or sent message leaves the thread to do. */
type Sent<R> = { row: R; payload: MessagePayload }

/**
 * `C`: the chat as the API answers it. `R`: its rows. `K`: its chat keys
 * as the device opened them. `X`: what this kind of chat shows besides.
 */
export abstract class ChatThread<C extends Chat, R extends ChatRow, K extends { keys: ReadonlyMap<string, unknown> }, X extends object> {
  readonly id: string
  /** What the chat shows, for `useThread`. Only the thread changes it (`set`). */
  readonly store: StoreApi<ChatState<C, R> & X>
  /** How many places show the chat now. */
  protected places = 0
  protected readonly rows = new Map<string, R>()
  protected readonly readouts = new Map<string, Readout>()
  protected readonly outgoing = new Map<string, Outgoing>()
  /** Of those whose files are still on their way: what stops them. */
  private readonly stops = new Map<string, AbortController>()
  /**
   * What each row's reactions said when last read: `complete` once nothing
   * they wait for is still to come, such as a key (else they are read again).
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
  private keys: K | null = null
  protected loaded = false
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
  /** Reads of the newest messages may overlap: the number of the last begun, and of the last begun that worked. */
  private refreshes = 0
  private worked = 0
  /** Wakes the thread when the next shown message's time is up. */
  private expiryTimer: ReturnType<typeof setTimeout> | null = null
  /** The sign-in it is of: what it reads after a sign-out is shown nowhere. */
  private readonly session = sessionGeneration()
  /** No longer used: what it reads after is shown nowhere either. */
  private disposed = false

  constructor(id: string, extra: X) {
    this.id = id
    this.store = createStore<ChatState<C, R> & X>()(() => ({ conversation: null, status: 'loading', error: null, messages: [], hasOlder: false, olderStatus: 'idle', refreshing: false, ...extra }))
  }

  // What each kind of chat does its own way

  /** Where the API has the chat. */
  protected abstract get path(): string

  /** Reads the chat and who is in it, and shows it (`set`). False: there are no messages to read in it. */
  protected abstract readChat(): Promise<boolean>
  protected abstract readPage(query: PageQuery): Promise<{ items: R[]; hasMore: boolean }>
  /** The chat keys, `rows`' among them, as this device opened them. */
  protected abstract readKeys(rows: R[]): Promise<K>
  /** Whether who wrote or reacted in `rows` is still to be read, though the chat keys are here. */
  protected lacksAuthors(_rows: R[]): boolean {
    return false
  }
  protected abstract readRow(row: R, keys: K): Promise<Readout>
  protected abstract readReactions(row: R, keys: K): Promise<ShownReaction[]>
  /** Whether nothing is still to come that would show more of the row's reactions. */
  protected reactionsComplete(row: R, keys: K): boolean {
    return row.reactions.every((reaction) => keys.keys.has(reaction.keyId))
  }
  /** The person's own reaction, shown before the server has it. */
  protected ownReaction(emoji: string): ShownReaction {
    return { emoji, mine: true }
  }
  /** Seals a message and posts it. */
  protected abstract post(outgoing: Outgoing, sealed: SealedFile[] | null): Promise<Sent<R>>
  protected abstract putReaction(row: R, emoji: string): Promise<MessageReactionList>
  protected abstract dropReaction(messageId: string): Promise<MessageReactionList>
  protected abstract reactionsOf(messageId: string): Promise<MessageReactionList>
  protected abstract postRead(upTo: string): Promise<void>
  protected abstract deleteRow(messageId: string): Promise<void>
  /** What the chat's line in the list says of `row`, besides what it reads. */
  protected previewOf(_row: R): Partial<Preview> {
    return {}
  }
  /** Rows this device had not seen came with a page. */
  protected came(_rows: R[]): void {}
  /** A message of the person's own was taken. */
  protected delivered(): void {}
  /** A message or reaction was refused: what the thread shows of why. */
  protected refused(_error: unknown): void {}
  /** The chat could not be read; returns whether what was shown of it goes. */
  protected gone(_error: unknown): boolean {
    return false
  }
  /** A `group_chat` or `chat_accepted` event: the chat itself is not as it was. */
  abstract chatChanged(shown: boolean): void

  snapshot = (): ChatState<C, R> & X => this.store.getState()

  protected get state(): ChatState<C, R> & X {
    return this.store.getState()
  }

  protected set(change: Partial<ChatState<C, R> & X>) {
    this.store.setState(change)
  }

  /** Something shows the chat, which is read for it, until what this returns is called. */
  show(): () => void {
    this.places++
    void this.open()
    return () => {
      this.places--
    }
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
    this.stopAll()
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer)
    this.expiryTimer = null
  }

  /** Rebuilds `messages` from the rows and what's on its way. */
  protected publish(change: Partial<ChatState<C, R>> = {}) {
    if (this.disposed || this.session !== sessionGeneration()) return
    this.dropExpired()
    const rows = [...this.rows.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
    const messages: Shown<R>[] = rows.map((row) => ({
      kind: 'row',
      id: row.id,
      row,
      readout: this.readouts.get(row.id) ?? { status: 'waiting' },
      reactions: this.reactionsShown(row.id),
    }))
    for (const outgoing of [...this.outgoing.values()].sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1)))
      messages.push({ kind: 'outgoing', id: `outgoing:${outgoing.clientId}`, outgoing })
    this.set({ ...change, messages } as Partial<ChatState<C, R> & X>)
    askWhileUndelivered()
    const newest = rows.at(-1)
    if (newest) {
      const readout = this.readouts.get(newest.id)
      if (readout)
        setPreview(this.id, {
          messageId: newest.id,
          mine: newest.mine,
          readout,
          files: newest.attachments.length,
          expiresAt: newest.expiresAt,
          ...this.previewOf(newest),
        })
    }
  }

  /** A row's reactions as read, with the person's own pick on its way in place of theirs. */
  private reactionsShown(messageId: string): ShownReaction[] {
    const shown = this.reactionReads.get(messageId)?.shown ?? []
    const pick = this.picks.get(messageId)
    if (!pick) return shown
    const others = shown.filter((reaction) => !reaction.mine)
    return pick.emoji ? [...others, this.ownReaction(pick.emoji)] : others
  }

  /** Whether a message of the person's own is on its way, or was refused. */
  hasUndelivered(): boolean {
    return this.outgoing.size > 0
  }

  protected get conversation(): C {
    if (!this.state.conversation) throw new Error('The conversation is not read yet')
    return this.state.conversation
  }

  /**
   * Keeps `row` as the server has it now. One its sender took back since
   * this device read it says nothing any more: the event that tells of it
   * may never have come (no stream at the time).
   */
  protected take(row: R) {
    this.rows.set(row.id, row)
    if (row.keyId !== null && (row.ciphertext === null || row.deletedAt !== null)) this.readouts.set(row.id, { status: 'deleted' })
  }

  /** Whether the chat is being read now. */
  protected get reading(): boolean {
    return this.opening !== null
  }

  /** Reads the chat, its newest page and the chat keys. */
  open(): Promise<void> {
    this.opening ??= this.load().finally(() => {
      this.opening = null
    })
    return this.opening
  }

  private async load(): Promise<void> {
    const refresh = ++this.refreshes
    this.set({ refreshing: true, error: null } as Partial<ChatState<C, R> & X>)
    try {
      if (!(await this.readChat())) {
        this.forget()
        return this.publish({ status: 'ready', refreshing: false })
      }
      const page = await this.readPage({ limit: PAGE })
      const news = page.items.filter((row) => !this.rows.has(row.id))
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
          const older = await this.readPage({ before, limit: PAGE })
          for (const row of older.items) this.take(row)
          before = older.items.map((row) => row.id).sort()[0]
          if (!older.hasMore) break
        }
      }
      this.olderStale = false
      const newestPaged = page.items.map((row) => row.id).sort().at(-1)
      if (newestPaged && (this.pagedUpTo === null || newestPaged > this.pagedUpTo)) this.pagedUpTo = newestPaged
      if (oldest && (this.pagedFrom === null || oldest < this.pagedFrom)) this.pagedFrom = oldest
      if (!this.loaded || gap) this.set({ hasOlder: page.hasMore } as Partial<ChatState<C, R> & X>)
      this.loaded = true
      this.came(news)
      // After the messages: a page may bring keys that weren't here a moment ago.
      await this.readAll(true)
      this.worked = Math.max(this.worked, refresh)
      this.publish({ status: 'ready', refreshing: false })
    } catch (error) {
      if (this.gone(error)) this.forget()
      this.set({ refreshing: false, error, ...(!this.loaded && { status: 'failed' }) } as Partial<ChatState<C, R> & X>)
    }
  }

  /**
   * Asks for the chat keys (with `fresh`, or when a row or a new reaction
   * needs one) and decrypts what isn't yet: messages, then reactions.
   */
  protected async readAll(fresh: boolean) {
    const unread = [...this.rows.values()].filter((row) => {
      const readout = this.readouts.get(row.id)
      return !readout || readout.status === 'waiting' || readout.status === 'unverified'
    })
    const changedReactions = [...this.rows.values()].filter((row) => this.reactionReads.get(row.id)?.signature !== signatureOf(row.reactions))
    if (unread.length === 0 && changedReactions.length === 0 && !fresh) return
    const toRead = [...new Set([...unread, ...changedReactions])]
    const needsKey = (keyId: string | null) => keyId !== null && !this.keys!.keys.has(keyId)
    const refetch =
      fresh ||
      !this.keys ||
      unread.some((row) => needsKey(row.keyId)) ||
      changedReactions.some((row) => row.reactions.some((reaction) => needsKey(reaction.keyId))) ||
      this.lacksAuthors(toRead)
    if (refetch) {
      this.keys = await this.readKeys(toRead)
    }
    const keys = this.keys!
    for (const row of unread) {
      const readout = await this.readRow(row, keys)
      // Taken back, or read again, meanwhile: what it says now stands.
      if (this.rows.get(row.id) === row) this.readouts.set(row.id, readout)
    }
    for (const row of [...this.rows.values()]) {
      const signature = signatureOf(row.reactions)
      const known = this.reactionReads.get(row.id)
      // Read again only when they changed, or keys came that some waited for.
      if (known && known.signature === signature && (known.complete || !refetch)) continue
      const shown = row.reactions.length ? await this.readReactions(row, keys) : []
      const complete = this.reactionsComplete(row, keys)
      if (this.rows.get(row.id) === row) this.reactionReads.set(row.id, { signature, shown, complete })
    }
  }

  /** The page before the oldest read, shown or past its time. */
  async loadOlder(): Promise<void> {
    const oldest = this.pagedFrom
    if (!oldest || this.state.olderStatus === 'loading') return
    this.set({ olderStatus: 'loading' } as Partial<ChatState<C, R> & X>)
    try {
      const page = await this.readPage({ before: oldest, limit: PAGE })
      for (const row of page.items) this.take(row)
      const older = page.items.map((row) => row.id).sort()[0]
      if (older && (this.pagedFrom === null || older < this.pagedFrom)) this.pagedFrom = older
      await this.readAll(false)
      this.publish({ hasOlder: page.hasMore, olderStatus: 'idle' })
    } catch {
      this.set({ olderStatus: 'failed' } as Partial<ChatState<C, R> & X>)
    }
  }

  /** What came after the newest shown (a live event, a poll, the tab back in view). */
  async loadNewer(): Promise<void> {
    if (!this.loaded) return this.open()
    let after = this.pagedUpTo ?? [...this.rows.keys()].sort().at(-1)
    if (!after) return this.open()
    const refresh = ++this.refreshes
    try {
      const news: R[] = []
      for (;;) {
        const page = await this.readPage({ after, limit: PAGE })
        news.push(...page.items.filter((row) => !this.rows.has(row.id)))
        for (const row of page.items) this.take(row)
        after = page.items.at(-1)?.id ?? after
        this.pagedUpTo = after
        if (!page.hasMore || page.items.length === 0) break
      }
      this.came(news)
      await this.readAll(false)
      this.worked = Math.max(this.worked, refresh)
      this.publish({ error: null })
    } catch (error) {
      // One begun later has worked: this says nothing of now.
      if (refresh < this.worked) return
      // The next event or poll tries again.
      this.set({ error } as Partial<ChatState<C, R> & X>)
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
      const { items } = await this.reactionsOf(messageId)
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
      const { items } = wanted ? await this.putReaction(now, wanted) : await this.dropReaction(messageId)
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
      this.refused(error)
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
      await this.postRead(newest.id)
      const current = this.state.conversation
      if (current && current.unreadCount !== 0) this.set({ conversation: { ...current, unreadCount: 0 } } as Partial<ChatState<C, R> & X>)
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

  /** Takes back a message whose files are still on their way. */
  cancel(clientId: string): void {
    const stop = this.stops.get(clientId)
    if (!stop) return
    this.stops.delete(clientId)
    stop.abort()
    this.outgoing.delete(clientId)
    this.publish()
  }

  private stopAll(): void {
    for (const stop of this.stops.values()) stop.abort()
    this.stops.clear()
  }

  /**
   * The person is out of the chat: none of its messages are theirs to see
   * here any more, also once they are in it again, and what was not
   * delivered never will be.
   */
  protected forget(): void {
    this.rows.clear()
    this.readouts.clear()
    this.reactionReads.clear()
    this.stopAll()
    this.outgoing.clear()
    this.pagedUpTo = null
    this.pagedFrom = null
    this.readUpTo = null
    this.loaded = false
    this.publish({ hasOlder: false } as Partial<ChatState<C, R>>)
    dropPreview(this.id)
  }

  /** Lets go of what came before row `id`, which is the first the person may see. */
  protected startFrom(id: string): void {
    const before = [...this.rows.keys()].filter((one) => one < id)
    if (before.length === 0) return
    for (const one of before) {
      this.rows.delete(one)
      this.readouts.delete(one)
      this.reactionReads.delete(one)
    }
    this.pagedFrom = id
    this.set({ hasOlder: false } as Partial<ChatState<C, R> & X>)
  }

  private update(clientId: string, change: Partial<Outgoing>) {
    const outgoing = this.outgoing.get(clientId)
    if (!outgoing) return
    this.outgoing.set(clientId, { ...outgoing, ...change })
    this.publish()
  }

  private async uploadAll(clientId: string, files: File[], signal: AbortSignal): Promise<SealedFile[]> {
    const videos = files.filter(isVideo)
    const ready: { file: Blob; name: string; type: string; poster?: Blob | null }[] = []
    // Making videos ready is the first half of what is shown, if there are any.
    const start = videos.length > 0 ? 0.5 : 0
    let made = 0
    for (const file of files) {
      const { name } = file
      if (!videos.includes(file)) {
        ready.push({ file, name, type: file.type || 'application/octet-stream' })
        continue
      }
      const onProgress = (fraction: number) => this.update(clientId, { progress: (start * (made + fraction)) / videos.length })
      onProgress(0)
      const video = await prepareVideo(file, { onProgress, signal })
      ready.push({ ...video, name: video.type.startsWith('video/mp4') ? name.replace(/\.(mov|webm|mkv|m4v|3gp)$/i, '.mp4') : name })
      made++
    }
    this.update(clientId, { progress: start })
    const withPreview = previewed(ready)
    // Each file counts twice as much as its preview in the progress shown.
    const weights = ready.map(({ file }, i) => file.size + (withPreview[i] ? 1 : 0))
    const total = weights.reduce((a, b) => a + b, 0) || 1
    let done = 0
    const uploaded = (bytes: number) => this.update(clientId, { progress: start + ((1 - start) * bytes) / total })
    const sealed: SealedFile[] = []
    const send = async (file: Blob, meta: { name: string; type: string }, onProgress?: (fraction: number) => void) => {
      const sent = await sealAndUpload(this.path, file, meta, { onProgress, signal })
      keepAttachment(this.path, sent.id, file, sent.ref)
      sealed.push(sent)
      return sent
    }
    for (const [i, { file, name, type, poster }] of ready.entries()) {
      const main = await send(file, { name, type }, (fraction) => uploaded(done + fraction * file.size))
      done += file.size
      if (withPreview[i]) {
        const preview = poster === undefined ? await makePreview(file) : poster
        if (preview) await send(preview, { name, type: previewType(main.ref.id) })
      }
      uploaded(done)
    }
    return sealed
  }

  private async deliver(clientId: string): Promise<void> {
    const outgoing = this.outgoing.get(clientId)
    if (!outgoing) return
    const stop = new AbortController()
    const attempt = async (uploaded: SealedFile[] | null) => {
      let sealed = uploaded
      if (!sealed && outgoing.files.length > 0) {
        this.stops.set(clientId, stop)
        sealed = await this.uploadAll(clientId, outgoing.files, stop.signal)
        stop.signal.throwIfAborted()
        // From here it goes to the server as a whole: too late to stop.
        this.stops.delete(clientId)
        this.update(clientId, { sealed, progress: 1 })
      }
      return this.post(outgoing, sealed)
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
      this.delivered()
    } catch (error) {
      if (stop.signal.aborted) return
      this.stops.delete(clientId)
      this.refused(error)
      this.update(clientId, { state: 'failed', error })
    }
  }

  /** The sender deletes a message, for everyone. */
  async remove(messageId: string): Promise<void> {
    await this.deleteRow(messageId)
    this.messageDeleted(messageId)
  }
}

type AnyThread = ChatThread<Chat, ChatRow, { keys: ReadonlyMap<string, unknown> }, object>

let threads = new Map<string, AnyThread>()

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

/** The thread of chat `id`: the one there is while it `fits` (is of the same device), or else what `make` gives. */
export function threadFor<T extends object>(id: string, fits: (known: object) => known is T, make: () => T): T {
  const known = threads.get(id)
  if (known && fits(known)) return known
  known?.dispose()
  const thread = make()
  threads.set(id, thread as unknown as AnyThread)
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
  else if (event.event === 'chat_accepted' || event.event === 'chat_request' || event.event === 'group_chat')
    thread.chatChanged(event.conversationId === shownConversation)
})

/** How often a chat with someone on another server asks for what it may have missed. */
export const REMOTE_POLL_MS = 60_000
/** How often messages that wait for their key ask for it again. */
const KEY_RETRY_MS = 30_000

/** The thread's state, kept live while shown: read on open, polled for a person elsewhere. */
export function useThread<S extends ChatState<unknown, ChatRow>>(
  thread: Pick<AnyThread, 'show' | 'loadNewer' | 'keysCame'> & { store: Pick<StoreApi<S>, 'getState' | 'getInitialState' | 'subscribe'> },
  remote: boolean,
): S {
  const state = useStore(thread.store, (now) => now)
  useEffect(() => {
    const leave = thread.show()
    const visible = () => document.visibilityState === 'visible'
    // Their server holds what it couldn't deliver for a while: asking is what brings it.
    const poll = remote ? setInterval(() => visible() && void thread.loadNewer(), REMOTE_POLL_MS) : undefined
    const keys = setInterval(() => {
      if (visible() && thread.store.getState().messages.some((m) => m.kind === 'row' && m.readout.status === 'waiting')) void thread.keysCame()
    }, KEY_RETRY_MS)
    const onVisible = () => {
      if (visible()) void thread.loadNewer()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      leave()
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
