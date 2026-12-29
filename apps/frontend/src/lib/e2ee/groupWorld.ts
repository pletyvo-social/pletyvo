import type { AccountRecordJson, GroupInviteJson } from '@pletyvo/e2ee'
import { ApiError } from '../api'
import type { MessageReactionView, TrustMarkJson } from '../messages/api'
import type { GroupChat, GroupEvent, GroupKeyBody, GroupMessagePage, GroupMessageRow, GroupReactionList } from '../messages/groupApi'
import type { ActorSummary } from '../views'
import { Device, type DeviceServer, newAccount } from './device'
import { GroupDevice, type GroupServer } from './groupDevice'

/*
 * For tests only: a server with one group chat, as the devices of its
 * people call it. It keeps to the rules of apps/backend/src/group-chats;
 * a test makes it lie by changing what it holds.
 */

/** `name`, or `name@server` for someone of another one. */
export const uriOf = (name: string) => {
  const [username, server = 'a.example'] = name.split('@')
  return `https://${server}/users/${username}`
}
/** Of an address, as the API takes it. */
const uriAt = (handle: string) => uriOf(handle.replace(/^@/, ''))

export const summaryOf = (actor: string): ActorSummary => {
  const username = actor.split('/').at(-1)!
  return {
    id: `id-of-${username}${new URL(actor).host === 'a.example' ? '' : `@${new URL(actor).host}`}`,
    type: 'person',
    username,
    handle: `@${username}@${new URL(actor).host}`,
    displayName: null,
    verified: false,
    url: actor,
    avatar: null,
    persona: null,
  }
}

type Person = { actor: string; state: 'invited' | 'member'; keyVersion: number; invite: GroupInviteJson | null; inviteProfile: string | null; from: number }
type Key = GroupKeyBody & { roster: number; profile: { number: number; ciphertext: string } | null }

const CHAT = 'c0000000-0000-7000-8000-000000000001'

export class GroupWorld {
  readonly chatId = CHAT
  groupId = ''
  owner = ''
  roster = 1
  profileNumber = 1
  profileKeyVersion = 1
  people: Person[] = []
  keys: Key[] = []
  rows: Omit<GroupMessageRow, 'mine'>[] = []
  records = new Map<string, AccountRecordJson[]>()
  marks = new Map<string, TrustMarkJson[]>()
  /** Whether the owner is a friend of whom they invite. */
  friends = true
  /** Every call a device made, by name. */
  calls: string[] = []
  /** Runs before each message or reaction is taken: what happens meanwhile. */
  beforeMessage: () => void = () => undefined

  current(actor: string) {
    return this.records.get(actor)!.at(-1)!
  }

  person(actor: string) {
    return this.people.find((one) => one.actor === actor)
  }

  line(kind: GroupEvent['kind'], senderUri: string, change: Partial<GroupEvent> = {}) {
    this.rows.push({ ...this.row(senderUri), event: { kind, subjectUri: null, proof: null, ...change } })
  }

  private row(senderUri: string) {
    return {
      id: String(this.rows.length + 1).padStart(4, '0'),
      conversationId: CHAT,
      senderUri,
      clientId: null,
      keyId: null,
      ciphertext: null,
      attachments: [],
      createdAt: new Date().toISOString(),
      deletedAt: null,
      expiresAt: null,
      retention: null,
      reactions: [],
      event: null,
    }
  }

  /** Someone out of the group: what `departFromGroup` does, also for a server that acts alone. */
  drop(actor: string) {
    this.people = this.people.filter((one) => one.actor !== actor)
    this.roster++
  }

  chatFor(actor: string): GroupChat {
    const me = this.person(actor)
    if (!me) throw new ApiError(404, 'GROUP_CHAT_UNAVAILABLE', 'none')
    const named = me.state === 'member' ? this.namedKey(actor) : undefined
    return {
      id: CHAT,
      groupId: this.groupId,
      owner: summaryOf(this.owner),
      state: me.state,
      muted: false,
      unreadCount: 0,
      roster: this.roster,
      memberCount: this.members().length,
      messageRetention: '90d',
      lastMessageId: this.rowsFor(actor).at(-1)?.id ?? null,
      lastMessageAt: new Date().toISOString(),
      profileNumber: this.profileNumber,
      profile: named ? { keyId: named.envelope.keyId, number: named.profile!.number } : null,
      invite: !named && me.invite ? { invite: me.invite, profile: me.inviteProfile!, fromFriend: this.friends } : null,
    }
  }

  members() {
    return this.people.filter((one) => one.state === 'member')
  }

  /** The newest named key `actor` has a wrap of, for the keys they have now. */
  private namedKey(actor: string) {
    const mine = this.keys.filter((key) => key.profile && this.wrapFor(actor, key))
    return mine.sort((a, b) => a.profile!.number - b.profile!.number || this.keys.indexOf(a) - this.keys.indexOf(b)).at(-1)
  }

  private wrapFor(actor: string, key: Key) {
    const { keyVersion } = this.person(actor)!
    const i = key.envelope.members.findIndex((one) => one.member === actor && one.keyVersion === keyVersion)
    return key.wraps[i]
  }

  private recordView(viewer: string, actor: string, keyVersion: number) {
    const record = this.records.get(actor)?.find((one) => one.keyVersion === keyVersion)
    return record ? [{ record, marks: [...(this.marks.get(`${viewer}|${actor}`) ?? [])] }] : []
  }

  mark(viewer: string, actor: string, mark: TrustMarkJson) {
    const key = `${viewer}|${actor}`
    this.marks.set(key, [...(this.marks.get(key) ?? []).filter((one) => one.keyVersion !== mark.keyVersion), mark])
  }

  private take(actor: string, { envelope, wraps }: GroupKeyBody) {
    const members = this.members()
    if (
      envelope.roster !== this.roster ||
      envelope.members.length !== members.length ||
      !envelope.members.every((one) => this.person(one.member)?.keyVersion === one.keyVersion) ||
      envelope.creator !== actor
    )
      throw stale()
    this.keys.push({ envelope, wraps, roster: this.roster, profile: null })
  }

  /** The routes of group chats as `actor` calls them. */
  groupServerFor(actor: string): GroupServer {
    const server: GroupServer = {
      groupChatById: async () => ({
        chat: this.chatFor(actor),
        members: this.people
          .filter((one) => this.person(actor)?.state === 'member' || one.actor === actor || one.actor === this.owner)
          .map(({ actor: uri, state, keyVersion, invite }) => ({ actor: summaryOf(uri), state, keyVersion, invite })),
      }),
      createGroupChat: async ({ groupId, key, profile }) => {
        this.groupId = groupId
        this.owner = actor
        this.people = [{ actor, state: 'member', keyVersion: this.current(actor).keyVersion, invite: null, inviteProfile: null, from: 0 }]
        this.take(actor, key)
        this.keys[0].profile = { number: 1, ciphertext: profile }
        this.line('created', actor)
        return this.chatFor(actor)
      },
      inviteToGroup: async (_id, { username, invite, profile }) => {
        const member = uriAt(username)
        if (invite.roster !== this.roster || invite.memberKeyVersion !== this.current(member).keyVersion) throw stale()
        this.people.push({ actor: member, state: 'invited', keyVersion: invite.memberKeyVersion, invite, inviteProfile: profile, from: 0 })
      },
      renewGroupInvites: async (_id, items) => {
        for (const invite of items) {
          if (invite.roster !== this.roster) throw stale()
          this.person(invite.member)!.invite = invite
        }
      },
      joinGroupChat: async () => {
        const me = this.person(actor)!
        me.state = 'member'
        me.from = this.rows.length
        this.line('joined', actor)
        this.roster++
        return this.chatFor(actor)
      },
      departFromGroup: async (_id, { memberId, proof }) => {
        const target = this.people.find((one) => (memberId === null ? one.actor === actor : summaryOf(one.actor).id === memberId))!
        if (target.state === 'invited') {
          this.people = this.people.filter((one) => one !== target)
          return
        }
        if (proof?.memberKeyVersion !== target.keyVersion) throw stale()
        this.drop(target.actor)
        if (target.actor === actor) this.line('left', actor, { proof })
        else this.line('removed', actor, { subjectUri: target.actor, proof })
      },
      groupKeysOf: async (_id, ids) => ({
        items: this.keys
          .filter((key) => (ids ? ids.includes(key.envelope.keyId) : key.roster === this.roster))
          .flatMap((key) => {
            const wrap = this.wrapFor(actor, key)
            return wrap ? [{ envelope: key.envelope, wrap }] : []
          }),
      }),
      postGroupKey: async (_id, body) => this.take(actor, body),
      groupProfileOf: async () => {
        const key = this.namedKey(actor)
        if (!key) throw new ApiError(404, 'GROUP_CHAT_UNAVAILABLE', 'none')
        return {
          ...key.profile!,
          key: { envelope: key.envelope, wrap: this.wrapFor(actor, key)! },
          records: [
            ...this.recordView(actor, key.envelope.creator, key.envelope.creatorKeyVersion),
            ...this.recordView(actor, this.owner, this.profileKeyVersion),
          ],
        }
      },
      putGroupProfile: async (_id, { keyId, number, ciphertext }) => {
        const key = this.keys.find((one) => one.envelope.keyId === keyId)
        if (!key || key.roster !== this.roster || number < this.profileNumber || number > this.profileNumber + 1) throw stale()
        if (key.profile && key.profile.number >= number) return
        key.profile = { number, ciphertext }
        if (number === this.profileNumber) return
        this.profileNumber = number
        this.profileKeyVersion = this.person(actor)!.keyVersion
        this.line('renamed', actor)
      },
      groupRecordsOf: async (_id, of) => ({ items: of.flatMap((one) => this.recordView(actor, one.actor, one.keyVersion)) }),
      putGroupTrust: async (_id, items) => {
        for (const { actor: subject, keyVersion, mark } of items) this.mark(actor, subject, { keyVersion, mark })
      },
      reactToGroupMessage: async (_id, messageId, { keyId, ciphertext }) => {
        this.beforeMessage()
        const row = this.message(actor, messageId)
        if (!this.keys.some((key) => key.envelope.keyId === keyId && key.roster === this.roster)) throw stale()
        this.setReactions(row, actor, { actorUri: actor, mine: false, keyId, ciphertext, publishedAt: new Date().toISOString() })
        return this.reactionsTo(actor, messageId)
      },
      postGroupMessage: async (_id, { clientId, keyId, ciphertext, attachmentIds }) => {
        this.beforeMessage()
        const repeated = this.rows.find((row) => row.senderUri === actor && row.clientId === clientId)
        if (repeated) return { ...repeated, mine: true }
        if (!this.keys.some((key) => key.envelope.keyId === keyId && key.roster === this.roster)) throw stale()
        const attachments = attachmentIds.map((id) => ({ id, ref: id, size: 100 }))
        const row = { ...this.row(actor), clientId, keyId, ciphertext, attachments }
        this.rows.push(row)
        return { ...row, mine: true }
      },
    }
    for (const name of Object.keys(server) as (keyof GroupServer)[]) {
      const call = server[name] as (...args: unknown[]) => Promise<unknown>
      ;(server as Record<string, unknown>)[name] = (...args: unknown[]) => {
        this.calls.push(name)
        return call(...args)
      }
    }
    return server
  }

  rowsFor(actor: string): GroupMessageRow[] {
    return this.rows.slice(this.person(actor)?.from ?? 0).map((row) => ({
      ...row,
      mine: row.senderUri === actor,
      reactions: row.reactions.map((one) => ({ ...one, mine: one.actorUri === actor })),
    }))
  }

  /** A message `actor` sees, as the server holds it. */
  private message(actor: string, messageId: string) {
    const row = this.rows.find((one) => one.id === messageId && this.rowsFor(actor).some((seen) => seen.id === one.id))
    if (!row || row.event || row.deletedAt) throw new ApiError(404, 'MESSAGE_NOT_FOUND', 'none')
    return row
  }

  private setReactions(row: { reactions: MessageReactionView[] }, actor: string, given: MessageReactionView | null) {
    row.reactions = [...row.reactions.filter((one) => one.actorUri !== actor), ...(given ? [given] : [])]
  }

  /** `GET /group-chats/{id}/messages/{messageId}/reactions`. */
  reactionsTo(actor: string, messageId: string): GroupReactionList {
    this.message(actor, messageId)
    const { reactions } = this.rowsFor(actor).find((row) => row.id === messageId)!
    return { items: reactions, people: reactions.map((one) => summaryOf(one.actorUri)) }
  }

  unreact(actor: string, messageId: string): GroupReactionList {
    this.setReactions(this.message(actor, messageId), actor, null)
    return this.reactionsTo(actor, messageId)
  }

  deleteMessage(actor: string, messageId: string) {
    const row = this.message(actor, messageId)
    if (row.senderUri !== actor) throw new ApiError(404, 'MESSAGE_NOT_FOUND', 'none')
    Object.assign(row, { ciphertext: null, attachments: [], reactions: [], deletedAt: new Date().toISOString() })
  }

  /** `GET /group-chats/{id}/messages`. */
  page(actor: string, { before, after, limit = 30 }: { before?: string; after?: string; limit?: number } = {}): GroupMessagePage {
    if (this.person(actor)?.state !== 'member') throw new ApiError(404, 'GROUP_CHAT_UNAVAILABLE', 'none')
    const rows = this.rowsFor(actor).filter((row) => (!before || row.id < before) && (!after || row.id > after))
    const items = after ? rows.slice(0, limit) : rows.toReversed().slice(0, limit)
    const uris = new Set(items.flatMap((row) => [row.senderUri, row.event?.subjectUri ?? row.senderUri, ...row.reactions.map((one) => one.actorUri)]))
    return { items, hasMore: rows.length > limit, people: [...uris].map(summaryOf) }
  }

  /** The routes of 1:1 chats a group needs: someone's record, and a mark about it. */
  private serverFor(viewer: string): DeviceServer {
    return {
      keyRecordOf: async (handle: string) => {
        const actor = uriAt(handle)
        return { record: this.current(actor), marks: this.marks.get(`${viewer}|${actor}`) ?? [] }
      },
      putTrustMark: async (handle: string, mark: TrustMarkJson) => this.mark(viewer, uriAt(handle), mark),
    } as unknown as DeviceServer
  }

  /** A person's first device; again for the same name, their device after starting over with new keys. */
  async join(name: string): Promise<GroupDevice> {
    const actor = uriOf(name)
    const before = this.records.get(actor) ?? []
    const { secrets, body } = await newAccount(actor, before.length + 1, before.length || null)
    this.records.set(actor, [...before, body.record])
    // Marks are made with a key of the root that is gone: a new one starts with none.
    for (const key of [...this.marks.keys()]) if (key.startsWith(`${actor}|`)) this.marks.delete(key)
    const me = this.person(actor)
    if (me && me.actor === this.owner) {
      me.keyVersion = before.length + 1
      this.roster++
      this.line('new_keys', actor)
    } else if (me) {
      this.drop(actor)
      this.line('new_keys', actor)
    }
    return new GroupDevice(new Device(actor, secrets, this.serverFor(actor)), this.groupServerFor(actor))
  }

  /** Another device of the same person: the same root, nothing else. */
  again(device: GroupDevice): GroupDevice {
    const { actor, root, keys, keyVersion, record } = device.device
    return new GroupDevice(new Device(actor, { root, keys, keyVersion, record }, this.serverFor(actor)), this.groupServerFor(actor))
  }
}

const stale = () => new ApiError(409, 'GROUP_CHAT_STALE', 'stale')
