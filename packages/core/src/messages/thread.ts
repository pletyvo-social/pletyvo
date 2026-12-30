import { ApiError } from '@pletyvo/api-client/api'
import type { AccountRecord } from '@pletyvo/e2ee'
import type { Conversation, MessageRow } from '@pletyvo/types'
import { ownKeysReplaced } from '../e2ee/account'
import {
  type ChatKeys,
  type Device,
  ForgedRecordError,
  KeysChangedError,
  OwnKeysReplacedError,
  takenAsWritten,
} from '../e2ee/device'
import { acceptConversation, block, conversationById, conversationPath, declineConversation, deleteMessage, markRead, messageReactions, messagesOf, unblock, unreactToMessage } from './api'
import { type ChatState, ChatThread, type Outgoing, type Shown as ShownRow, threadFor } from './chatThread'
import type { SealedFile } from './files'
import { refreshUnreadMessages } from './unread'

export { isConversationShown, type Outgoing, REMOTE_POLL_MS, setShownConversation, useThread } from './chatThread'

/*
 * A conversation with one person: besides its messages (./chatThread.ts),
 * whether their keys changed, and what the two of them set for the chat.
 */

export type Shown = ShownRow<MessageRow>

type Keys = {
  /** The other person's keys changed: nothing is sent until the person accepts. */
  changed: AccountRecord | null
  /** Looking up the other person's keys failed: why. */
  recordError: unknown
}

export type ThreadState = ChatState<Conversation, MessageRow> & Keys

export class Thread extends ChatThread<Conversation, MessageRow, ChatKeys, Keys> {
  readonly device: Device

  constructor(id: string, device: Device) {
    super(id, { changed: null, recordError: null })
    this.device = device
  }

  protected get path(): string {
    return conversationPath(this.id)
  }

  protected async readChat(): Promise<boolean> {
    const conversation = await conversationById(this.id)
    this.set({ conversation })
    // Read every time a chat opens: how a device notices someone started over.
    await this.lookUpOther(conversation)
    return true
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

  protected readPage(query: { before?: string; after?: string; limit?: number }) {
    return messagesOf(this.id, query)
  }

  protected async readKeys(): Promise<ChatKeys> {
    const keys = await this.device.chatKeys(this.conversation)
    if (keys.changed && !this.state.changed) this.set({ changed: keys.changed })
    return keys
  }

  protected readRow(row: MessageRow, keys: ChatKeys) {
    return this.device.read(this.conversation, row, keys)
  }

  protected readReactions(row: MessageRow, keys: ChatKeys) {
    return this.device.readReactions(this.conversation, row, keys)
  }

  protected post({ sticker, text, clientId }: Outgoing, sealed: SealedFile[] | null) {
    return this.device.send(this.conversation, {
      ...(sticker && { sticker }),
      text,
      files: sealed?.map((file) => file.ref) ?? [],
      attachmentIds: sealed?.map((file) => file.id) ?? [],
      clientId,
    })
  }

  protected putReaction(row: MessageRow, emoji: string) {
    return this.device.react(this.conversation, row, emoji)
  }

  protected dropReaction(messageId: string) {
    return unreactToMessage(this.id, messageId)
  }

  protected reactionsOf(messageId: string) {
    return messageReactions(this.id, messageId)
  }

  protected postRead(upTo: string) {
    return markRead(this.id, upTo)
  }

  protected deleteRow(messageId: string) {
    return deleteMessage(this.id, messageId)
  }

  protected override came(rows: MessageRow[]): void {
    // A change of retention (theirs, or one from another device) has no
    // event of its own, and may have come after the conversation was read:
    // the chat menu would offer the old value.
    if (rows.some((row) => row.retention !== null)) void this.refreshConversation()
  }

  protected override delivered(): void {
    // Writing back to a request accepts it.
    const state = this.state.conversation?.state
    if (state && state !== 'accepted' && state !== 'request_sent') void this.refreshConversation()
  }

  protected override refused(error: unknown): void {
    if (error instanceof KeysChangedError) this.set({ changed: error.record })
    if (error instanceof OwnKeysReplacedError) ownKeysReplaced()
  }

  chatChanged(): void {
    void this.refreshConversation()
  }

  /** The conversation's state changed (accepted, a request): read it again. */
  async refreshConversation(): Promise<void> {
    try {
      this.set({ conversation: await conversationById(this.id) })
    } catch {
      // Kept as it was.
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
      this.refused(error)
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

/** The thread of conversation `id` on `device`: the same one while the device is. */
export function threadOf(id: string, device: Device): Thread {
  return threadFor(
    id,
    (known): known is Thread => known instanceof Thread && known.device === device,
    () => new Thread(id, device),
  )
}
