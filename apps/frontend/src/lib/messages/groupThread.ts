import type { AccountRecord, GroupProfile } from '@pletyvo/e2ee'
import { ApiError } from '../api'
import { ownKeysReplaced } from '../e2ee/account'
import { KeysChangedError, OwnKeysReplacedError, type Readout, type ShownReaction } from '../e2ee/device'
import { ForgedRosterError, type GroupDevice, type GroupKeys } from '../e2ee/groupDevice'
import type { ActorSummary } from '../views'
import { type ChatState, ChatThread, type Outgoing, type Shown, threadFor } from './chatThread'
import type { SealedFile } from './files'
import {
  deleteGroupChat,
  deleteGroupMessage,
  type GroupChat,
  type GroupMember,
  groupMessageReactions,
  type GroupMessageRow,
  groupMessagesOf,
  groupPath,
  type GroupReactionList,
  markGroupRead,
  setGroupMuted,
  unreactToGroupMessage,
} from './groupApi'
import type { Preview } from './previews'
import { refreshUnreadMessages } from './unread'

/*
 * A group chat: besides its messages (./chatThread.ts), who is in it as
 * this device checked it, and its name. Someone invited sees the name and
 * who invites, and no messages yet.
 */

type Group = {
  /** Everyone in it or invited, the owner first. */
  members: GroupMember[]
  /** Whom its messages and reactions name, by actor URI, also those who left. */
  people: ReadonlyMap<string, ActorSummary>
  /** Null until it is read, or while this device can't tell. */
  profile: GroupProfile | null
  /** Whose keys changed: nothing is sent until the person accepts them. */
  changed: AccountRecord[]
  /** In the list without the owner's word: nothing is sent. */
  forged: ActorSummary[]
}

export type GroupThreadState = ChatState<GroupChat, GroupMessageRow> & Group
export type GroupShown = Shown<GroupMessageRow>

const sameKeys = (a: AccountRecord) => (b: AccountRecord) => a.actor === b.actor && a.keyVersion === b.keyVersion

export class GroupThread extends ChatThread<GroupChat, GroupMessageRow, GroupKeys, Group> {
  readonly device: GroupDevice
  /** The group changed while it was being read: once more after. */
  private again = false

  constructor(id: string, device: GroupDevice) {
    super(id, { members: [], people: new Map(), profile: null, changed: [], forged: [] })
    this.device = device
  }

  private met(actors: ActorSummary[]): ReadonlyMap<string, ActorSummary> {
    return new Map([...this.state.people, ...actors.map((actor) => [actor.url, actor] as const)])
  }

  protected get path(): string {
    return groupPath(this.id)
  }

  protected async readChat(): Promise<boolean> {
    const details = await this.device.details(this.id)
    const { chat, members } = details
    const inIt = chat.state === 'member'
    const { changed, forged } = inIt ? await this.device.check(details) : { changed: [], forged: [] }
    this.set({ conversation: chat, members, changed, forged, people: this.met(members.map((member) => member.actor)) })
    void this.readName(chat)
    return inIt
  }

  /** Beside the messages, not before them: it may take a chat key of its own. */
  private async readName(chat: GroupChat): Promise<void> {
    try {
      const profile = await this.device.profile(chat)
      if (profile !== this.state.profile) this.set({ profile })
      if (chat.state === 'member') await this.device.carryName(chat)
    } catch {
      // Read again with the group.
    }
  }

  protected async readPage(query: { before?: string; after?: string; limit?: number }) {
    const page = await groupMessagesOf(this.id, query)
    this.set({ people: this.met(page.people) })
    return page
  }

  protected async readKeys(rows: GroupMessageRow[]): Promise<GroupKeys> {
    const keys = await this.device.keysFor(this.conversation, rows)
    const more = keys.changed.filter((record) => !this.state.changed.some(sameKeys(record)))
    if (more.length > 0) this.set({ changed: [...this.state.changed, ...more] })
    return keys
  }

  protected override lacksAuthors(rows: GroupMessageRow[]): boolean {
    return this.device.lacksAuthors(this.id, rows)
  }

  protected async readRow(row: GroupMessageRow, keys: GroupKeys): Promise<Readout> {
    if (row.event) return { status: 'line', proven: await this.device.proven(this.conversation, row) }
    return this.device.read(this.conversation, row, keys)
  }

  protected readReactions(row: GroupMessageRow, keys: GroupKeys) {
    return this.device.readReactions(this.conversation, row, keys)
  }

  protected override reactionsComplete(row: GroupMessageRow, keys: GroupKeys): boolean {
    // Those of someone whose keys changed show once the person accepts them.
    return super.reactionsComplete(row, keys) && !row.reactions.some(({ actorUri }) => keys.changed.some((record) => record.actor === actorUri))
  }

  protected override ownReaction(emoji: string): ShownReaction {
    return { emoji, mine: true, actorUri: this.device.device.actor }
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

  protected putReaction(row: GroupMessageRow, emoji: string) {
    return this.reactionsNow(this.device.react(this.conversation, row, emoji))
  }

  protected dropReaction(messageId: string) {
    return this.reactionsNow(unreactToGroupMessage(this.id, messageId))
  }

  protected reactionsOf(messageId: string) {
    return this.reactionsNow(groupMessageReactions(this.id, messageId))
  }

  /** A message's reactions, once whom they name is known here. */
  private async reactionsNow(asked: Promise<GroupReactionList>): Promise<GroupReactionList> {
    const list = await asked
    this.set({ people: this.met(list.people) })
    return list
  }

  protected postRead(upTo: string) {
    return markGroupRead(this.id, upTo)
  }

  protected deleteRow(messageId: string) {
    return deleteGroupMessage(this.id, messageId)
  }

  protected override previewOf(row: GroupMessageRow): Partial<Preview> {
    const { people } = this.state
    const subject = row.event?.subjectUri
    return { group: { sender: people.get(row.senderUri) ?? null, event: row.event, subject: (subject && people.get(subject)) || null } }
  }

  protected override refused(error: unknown): void {
    if (error instanceof OwnKeysReplacedError) ownKeysReplaced()
    // Whom it is about shows above the messages, once the group is read again.
    if (error instanceof KeysChangedError || error instanceof ForgedRosterError) this.chatChanged(true)
  }

  protected override gone(error: unknown): boolean {
    if (error instanceof OwnKeysReplacedError) ownKeysReplaced()
    if (!(error instanceof ApiError && error.code === 'GROUP_CHAT_UNAVAILABLE')) return false
    this.set({ conversation: null, members: [], profile: null, changed: [], forged: [] })
    return true
  }

  chatChanged(shown: boolean): void {
    // One not on screen is read whole when it is opened. An invitation is
    // on screen too, though nothing in it counts as `shown`.
    if ((!shown && this.listeners.size === 0) || this.again) return
    if (!this.reading) return void this.open()
    this.again = true
    void this.open().finally(() => {
      this.again = false
      void this.open()
    })
  }

  /** The person accepts these keys as the ones these people have now, and what waited for that goes on. */
  async acceptChangedKeys(records: AccountRecord[]): Promise<void> {
    await this.device.accept(this.conversation, records)
    this.set({ changed: this.state.changed.filter((record) => !records.some(sameKeys(record))) })
    await this.keysCame()
    if (this.state.changed.length > 0) return
    for (const outgoing of this.outgoing.values()) if (outgoing.error instanceof KeysChangedError) this.retry(outgoing.clientId)
  }

  async join(): Promise<void> {
    const joined = await this.device.join(this.conversation)
    // Begun before, it may still answer the invitation.
    if (this.reading) await this.open()
    // They are in, also if the group can't be read just now.
    this.set({ conversation: joined })
    await this.open()
    void refreshUnreadMessages()
  }

  /** Leaves the group, or declines its invitation. */
  async leave(): Promise<void> {
    await this.device.leave(this.conversation)
    this.dropOutgoing()
  }

  /** The owner deletes the group for everyone. */
  async deleteAll(): Promise<void> {
    await deleteGroupChat(this.id)
    this.dropOutgoing()
  }

  /** The owner takes someone out, or their invitation back. */
  async removeMember(actor: string): Promise<void> {
    await this.device.remove(this.conversation, actor)
    await this.open()
  }

  async invite(who: ActorSummary): Promise<void> {
    await this.device.invite(this.conversation, who)
    await this.open()
  }

  async rename(profile: GroupProfile): Promise<void> {
    await this.device.rename(this.conversation, profile)
    this.set({ profile })
    await this.open()
  }

  async mute(muted: boolean): Promise<void> {
    await setGroupMuted(this.id, muted)
    this.set({ conversation: { ...this.conversation, muted } })
    void refreshUnreadMessages()
  }
}

/** The thread of group `id` on `device`: the same one while the device is. */
export function groupThreadOf(id: string, device: GroupDevice): GroupThread {
  return threadFor(
    id,
    (known): known is GroupThread => known instanceof GroupThread && known.device === device,
    () => new GroupThread(id, device),
  )
}
