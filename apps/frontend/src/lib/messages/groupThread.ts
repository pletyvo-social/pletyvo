import type { AccountRecord, GroupProfile } from '@pletyvo/e2ee'
import { ApiError } from '../api'
import { ownKeysReplaced } from '../e2ee/account'
import { KeysChangedError, OwnKeysReplacedError, type Readout } from '../e2ee/device'
import { ForgedRosterError, type GroupDevice, type GroupKeys } from '../e2ee/groupDevice'
import type { ActorSummary } from '../views'
import type { MessageReactionList } from './api'
import { type ChatState, ChatThread, type Outgoing, type Shown, threadFor } from './chatThread'
import { deleteGroupChat, type GroupChat, type GroupMember, type GroupMessageRow, groupMessagesOf, markGroupRead, setGroupMuted } from './groupApi'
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
  /** Whom its messages name, by actor URI, also those who left. */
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

  protected async readRow(row: GroupMessageRow, keys: GroupKeys): Promise<Readout> {
    if (row.event) return { status: 'line', proven: await this.device.proven(this.conversation, row) }
    return this.device.read(this.conversation, row, keys)
  }

  protected async readReactions() {
    return []
  }

  protected post({ text, clientId }: Outgoing) {
    return this.device.send(this.conversation, { text, clientId })
  }

  protected putReaction(): Promise<MessageReactionList> {
    return Promise.reject(new Error('Not in groups yet'))
  }

  protected dropReaction(): Promise<MessageReactionList> {
    return Promise.reject(new Error('Not in groups yet'))
  }

  protected reactionsOf(): Promise<MessageReactionList> {
    return Promise.resolve({ items: [] })
  }

  protected postRead(upTo: string) {
    return markGroupRead(this.id, upTo)
  }

  protected deleteRow(): Promise<void> {
    return Promise.reject(new Error('Not in groups yet'))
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
    // One not on screen is read whole when it is opened.
    if (!shown || this.again) return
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
    await this.device.join(this.conversation)
    await this.open()
    void refreshUnreadMessages()
  }

  /** Leaves the group, or declines its invitation. */
  leave(): Promise<void> {
    return this.device.leave(this.conversation)
  }

  /** The owner deletes the group for everyone. */
  deleteAll(): Promise<void> {
    return deleteGroupChat(this.id)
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
