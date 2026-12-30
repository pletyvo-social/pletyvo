import { ApiError } from '@pletyvo/api-client/api'
import {
  type AccountRecord,
  accountRecordFromJson,
  type AttachmentRef,
  createGroupKey,
  decryptGroupMessage,
  decryptGroupReaction,
  E2eeError,
  encryptGroupMessage,
  encryptGroupReaction,
  fromBase64Url,
  groupDepartureFromJson,
  groupDepartureToJson,
  type GroupInvite,
  groupInviteFromJson,
  groupInviteToJson,
  type GroupKeyEnvelope,
  groupKeyFromJson,
  groupKeyToJson,
  type GroupProfile,
  groupWrapFromJson,
  groupWrapToJson,
  inviteSpent,
  isGroupIdOf,
  makeGroupId,
  makeTrustMark,
  type OpenedGroupProfile,
  openGroupKey,
  openGroupProfile,
  openInviteProfile,
  pickGroupKey,
  sealGroupProfile,
  sealInviteProfile,
  signGroupDeparture,
  signGroupInvite,
  signGroupProfile,
  type StickerPayload,
  type TextPayload,
  toBase64Url,
  type TrustMark,
  verifyAccountRecord,
  verifyGroupDeparture,
  verifyGroupInvite,
} from '@pletyvo/e2ee'
import type {
  ActorSummary,
  GroupChat,
  GroupChatDetails,
  GroupKeyItem,
  GroupMember,
  GroupMessageRow,
  GroupReactionList,
  KeyRecordView,
  TrustMarkJson,
} from '@pletyvo/types'
import * as http from '../messages/groupApi'
import type { KeyVersionOf } from '../messages/groupApi'
import { type Device, KeysChangedError, OwnKeysReplacedError, type Readout, type ShownReaction } from './device'

/*
 * A person's device in group chats. As in ./device.ts, the server is the
 * party it does not trust. Here that is above all who is in the group:
 * everyone in it must be invited by a signature of the owner, whom the
 * group's id names, with the very keys the server shows and this person's
 * devices know. Nothing is encrypted for a list that doesn't hold.
 */

/** The routes a device calls: the API, or a fake one in tests. */
export type GroupServer = Pick<
  typeof http,
  | 'groupChatById'
  | 'createGroupChat'
  | 'inviteToGroup'
  | 'renewGroupInvites'
  | 'joinGroupChat'
  | 'departFromGroup'
  | 'groupKeysOf'
  | 'postGroupKey'
  | 'groupProfileOf'
  | 'putGroupProfile'
  | 'groupRecordsOf'
  | 'putGroupTrust'
  | 'postGroupMessage'
  | 'reactToGroupMessage'
>

/** Who is in the group is not as its owner signed it. */
export class ForgedRosterError extends Error {
  constructor() {
    super('The list of members is not what the owner signed')
    this.name = 'ForgedRosterError'
  }
}

/** The owner started over, and nobody has passed the group's name on to their new keys yet. */
export class NoGroupNameError extends Error {
  constructor() {
    super('This device cannot read the name of the group')
    this.name = 'NoGroupNameError'
  }
}

/** Someone isn't in the group the way this person last saw: nothing was done, for them to decide again. */
export class MembershipChangedError extends Error {
  /** Whether it is about this person themselves. */
  readonly own: boolean
  /** How they are in it now. */
  readonly state: GroupMember['state']

  constructor(own: boolean, state: GroupMember['state']) {
    super('This person joined, or was invited again, in the meantime')
    this.name = 'MembershipChangedError'
    this.own = own
    this.state = state
  }
}

type RosterMember = { actor: ActorSummary; record: AccountRecord; invite: GroupInvite | null }

/** Who is in the group, as this device checked it. */
export type GroupRoster = {
  number: number
  chat: GroupChat
  members: RosterMember[]
  /** Records that are not the ones known of these people: this person accepts them first. */
  changed: AccountRecord[]
  /** In the list without the owner's word. */
  forged: ActorSummary[]
}

type OpenedKey = { envelope: GroupKeyEnvelope; chatKey: Uint8Array }

/** The chat keys of some messages, as this device can use them. */
export type GroupKeys = {
  keys: ReadonlyMap<string, OpenedKey>
  /** Keys made by someone whose own keys this person hasn't accepted. */
  unverifiedKeyIds: Set<string>
  changed: AccountRecord[]
}

/** How often the members may change while one message is on its way. */
const TRIES = 5
/** As many as the server answers at once. */
const KEYS_AT_ONCE = 50
const RECORDS_AT_ONCE = 100

const isStale = (error: unknown) => error instanceof ApiError && error.code === 'GROUP_CHAT_STALE'
const nameOf = ({ actor, keyVersion }: KeyVersionOf) => `${keyVersion} ${actor}`
const versionOf = ({ actor, keyVersion }: AccountRecord): KeyVersionOf => ({ actor, keyVersion })
const marksFrom = (marks: TrustMarkJson[]): TrustMark[] => marks.map(({ keyVersion, mark }) => ({ keyVersion, mark: fromBase64Url(mark) }))

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** What `read` gives, or null when it isn't of the right shape or doesn't open. */
function orNull<T>(read: () => T): T | null {
  try {
    return read()
  } catch (error) {
    if (error instanceof E2eeError) return null
    throw error
  }
}

export class GroupDevice {
  readonly device: Device
  private readonly server: GroupServer
  /** Records that verify, of each person and version met, with this person's marks about them. */
  private readonly records = new Map<string, { record: AccountRecord; marks: TrustMark[] }>()
  /** Per chat: the keys opened so far, by id. */
  private readonly opened = new Map<string, Map<string, OpenedKey>>()
  private readonly rosters = new Map<string, GroupRoster>()
  /** Per chat: the id everything in it is signed under. It never changes. */
  private readonly groupIds = new Map<string, string>()
  /** Per chat: who was in it by the owner's word, or by a key of someone who was. */
  private readonly vouched = new Map<string, Set<string>>()
  /** Per chat: the latest name read, and what it was read from. */
  private readonly names = new Map<string, OpenedGroupProfile & { from: string }>()
  /** Signatures of invitations that were verified: a list is checked again with every change. */
  private readonly verifiedInvites = new Set<string>()

  constructor(device: Device, server: GroupServer = http) {
    this.device = device
    this.server = server
  }

  private get actor(): string {
    return this.device.actor
  }

  private openedOf(chatId: string): Map<string, OpenedKey> {
    const known = this.opened.get(chatId) ?? new Map<string, OpenedKey>()
    this.opened.set(chatId, known)
    return known
  }

  private vouchedIn(chatId: string): Set<string> {
    const known = this.vouched.get(chatId) ?? new Set<string>()
    this.vouched.set(chatId, known)
    return known
  }

  // Whose keys are whose

  /** Reads the records this device lacks, and again those that differ from the ones known: another device may have accepted them. */
  private async load(chatId: string, of: KeyVersionOf[]): Promise<void> {
    const wanted = new Map<string, KeyVersionOf>()
    for (const one of of) {
      const known = this.records.get(nameOf(one))
      if (this.isOwn(one) || (known && this.device.standingOf(known.record, known.marks) !== 'changed')) continue
      wanted.set(nameOf(one), one)
    }
    for (const batch of chunks([...wanted.values()], RECORDS_AT_ONCE)) {
      const { items } = await this.server.groupRecordsOf(chatId, batch)
      for (const item of items) this.take(item)
    }
  }

  /** Keeps a record the server answered, if it verifies: whether this device goes by it is `standing`'s to say. */
  private take(view: KeyRecordView): void {
    const record = orNull(() => accountRecordFromJson(view.record))
    if (record && verifyAccountRecord(record)) this.records.set(nameOf(record), { record, marks: marksFrom(view.marks) })
  }

  private isOwn({ actor, keyVersion }: KeyVersionOf): boolean {
    return actor === this.actor && keyVersion === this.device.keyVersion
  }

  private recordOf(of: KeyVersionOf): AccountRecord | undefined {
    return this.isOwn(of) ? this.device.record : this.records.get(nameOf(of))?.record
  }

  /** Whether this device goes by a record it has: `new` until it is met. */
  private standing(of: KeyVersionOf): 'trusted' | 'new' | 'changed' | 'unknown' {
    if (this.isOwn(of)) return 'trusted'
    const known = this.records.get(nameOf(of))
    // The person's own from before they started over: nothing is known of those keys any more.
    if (!known || of.actor === this.actor) return 'unknown'
    const standing = this.device.standingOf(known.record, known.marks)
    return standing === 'first_contact' ? 'new' : standing
  }

  /** Whether this person accepted these keys, on any of their devices as far as this one knows. */
  goesBy(record: AccountRecord): boolean {
    return this.standing(versionOf(record)) === 'trusted'
  }

  /** Remembers people met for the first time, for every device of this person. */
  private async meet(chatId: string, of: KeyVersionOf[]): Promise<void> {
    const met = new Map<string, AccountRecord>()
    for (const one of of) if (this.standing(one) === 'new') met.set(one.actor, this.recordOf(one)!)
    await this.mark(chatId, [...met.values()])
  }

  private async mark(chatId: string, records: AccountRecord[]): Promise<void> {
    if (records.length === 0) return
    const marks = records.map((record) => ({ keyVersion: record.keyVersion, mark: makeTrustMark(this.device.keys.trustKey, record) }))
    await this.server.putGroupTrust(
      chatId,
      marks.map(({ keyVersion, mark }, i) => ({ actor: records[i].actor, keyVersion, mark: toBase64Url(mark) })),
    )
    for (const [i, record] of records.entries()) {
      const known = this.records.get(nameOf(record))
      this.records.set(nameOf(record), { record, marks: [...(known?.marks ?? []), marks[i]] })
      this.device.accepted(record)
    }
  }

  /** The person accepts these keys as the ones these people have now. */
  async accept(chat: GroupChat, records: AccountRecord[]): Promise<void> {
    await this.mark(chat.id, records)
    this.rosters.delete(chat.id)
  }

  // Who is in the group

  /** The chat and its people as the server has them: for someone invited, the owner and themselves. */
  details(chatId: string): Promise<GroupChatDetails> {
    return this.server.groupChatById(chatId)
  }

  /** Reads who is in the group, and checks each of them. Whom it meets for the first time it remembers. */
  async roster(chatId: string): Promise<GroupRoster> {
    return this.check(await this.server.groupChatById(chatId))
  }

  /** The same, of what the server answered for a chat this person is in. */
  async check({ chat: now, members }: GroupChatDetails): Promise<GroupRoster> {
    const owner = now.owner.url
    const present = members.filter((member) => member.state === 'member')
    const me = present.find((member) => member.actor.url === this.actor)
    if (!me) throw new ApiError(404, 'GROUP_CHAT_UNAVAILABLE', 'Not in this group')
    if (me.keyVersion !== this.device.keyVersion) throw new OwnKeysReplacedError()
    const groupId = this.groupIds.get(now.id) ?? now.groupId
    if (now.groupId !== groupId || !isGroupIdOf(groupId, owner)) throw new ForgedRosterError()
    this.groupIds.set(now.id, groupId)

    let invites = new Map<string, GroupInvite | null>()
    for (const { actor, invite } of present) invites.set(actor.url, invite && orNull(() => groupInviteFromJson(invite)))
    await this.load(now.id, [
      ...present.map(({ actor, keyVersion }) => ({ actor: actor.url, keyVersion })),
      ...[...invites.values()].flatMap((invite) => (invite ? { actor: owner, keyVersion: invite.ownerKeyVersion } : [])),
    ])
    if (owner === this.actor) invites = await this.renew(now, present, invites)

    const changed = new Map<string, AccountRecord>()
    const forged: ActorSummary[] = []
    const checked: RosterMember[] = []
    for (const { actor, keyVersion } of present) {
      const of = { actor: actor.url, keyVersion }
      const record = this.recordOf(of)
      const invite = invites.get(actor.url) ?? null
      if (!record || (actor.url !== owner && !this.isInvited(now, record, invite))) {
        forged.push(actor)
        continue
      }
      checked.push({ actor, record, invite })
      const signer = invite && { actor: owner, keyVersion: invite.ownerKeyVersion }
      for (const one of signer ? [of, signer] : [of]) if (this.standing(one) === 'changed') changed.set(nameOf(one), this.recordOf(one)!)
    }
    // Someone vouched for by keys of the owner that are not accepted yet is not met before they are.
    const met = checked.filter(({ invite }) => !invite || this.standing({ actor: owner, keyVersion: invite.ownerKeyVersion }) !== 'changed')
    await this.meet(now.id, [
      ...met.map(({ record }) => versionOf(record)),
      ...met.flatMap(({ invite }) => (invite ? { actor: owner, keyVersion: invite.ownerKeyVersion } : [])),
    ])
    const vouched = this.vouchedIn(now.id)
    for (const { record } of met) vouched.add(nameOf(record))
    const roster = { number: now.roster, chat: now, members: checked, changed: [...changed.values()], forged }
    this.rosters.set(now.id, roster)
    return roster
  }

  /** Whether the owner signed that this person, with these keys, may be in, and they have not gone since. */
  private isInvited(chat: GroupChat, record: AccountRecord, invite: GroupInvite | null): boolean {
    const ownerRecord = invite && this.recordOf({ actor: chat.owner.url, keyVersion: invite.ownerKeyVersion })
    if (!ownerRecord) return false
    const seen = `${toBase64Url(invite.signature)} ${nameOf(record)} ${toBase64Url(record.signingKey)}`
    if (!this.verifiedInvites.has(seen)) {
      if (!verifyGroupInvite(invite, { groupId: chat.groupId, ownerRecord, memberRecord: record })) return false
      this.verifiedInvites.add(seen)
    }
    return !inviteSpent(invite, this.envelopesOf(chat.id))
  }

  private envelopesOf(chatId: string): GroupKeyEnvelope[] {
    return [...this.openedOf(chatId).values()].map((key) => key.envelope)
  }

  /**
   * The owner started over: signs the invitations of those who are in
   * again, with the keys they have now. Who joins later has never seen the
   * old ones, and could check nobody.
   */
  private async renew(chat: GroupChat, present: GroupMember[], invites: Map<string, GroupInvite | null>): Promise<Map<string, GroupInvite | null>> {
    const renewed = new Map(invites)
    for (const { actor, keyVersion } of present) {
      const invite = invites.get(actor.url)
      const record = this.recordOf({ actor: actor.url, keyVersion })
      if (!invite || !record || invite.ownerKeyVersion === this.device.keyVersion || !this.isInvited(chat, record, invite)) continue
      renewed.set(actor.url, signGroupInvite({ groupId: chat.groupId, owner: this.device.holder, member: record, roster: chat.roster }))
    }
    const items = [...renewed].flatMap(([actor, invite]) => (invite && invite !== invites.get(actor) ? groupInviteToJson(invite) : []))
    if (items.length > 0) await this.server.renewGroupInvites(chat.id, items)
    return renewed
  }

  // Chat keys

  /** The chat keys of `rows` and their reactions, with the records of who wrote and reacted. Asked for once each. */
  async keysFor(chat: GroupChat, rows: readonly GroupMessageRow[]): Promise<GroupKeys> {
    const opened = this.openedOf(chat.id)
    const ids = [...new Set(rows.flatMap((row) => [row.keyId ?? [], ...row.reactions.map((one) => one.keyId)].flat()))].filter((id) => !opened.has(id))
    const items: GroupKeyItem[] = []
    for (const batch of chunks(ids, KEYS_AT_ONCE)) items.push(...(await this.server.groupKeysOf(chat.id, batch)).items)
    const { unverifiedKeyIds, changed } = await this.open(chat, items)

    const authors = this.authorsOf(chat.id, rows)
    await this.load(chat.id, authors)
    if (authors.some((author) => this.standing(author) === 'new')) {
      if (!this.rosters.has(chat.id)) await this.roster(chat.id)
      const vouched = this.vouchedIn(chat.id)
      await this.meet(chat.id, authors.filter((author) => vouched.has(nameOf(author))))
    }
    for (const author of authors) if (this.standing(author) === 'changed') changed.set(nameOf(author), this.recordOf(author)!)
    return { keys: opened, unverifiedKeyIds, changed: [...changed.values()] }
  }

  /** Whether `keysFor()` would learn whose keys some of `rows` are signed with. */
  lacksAuthors(chatId: string, rows: readonly GroupMessageRow[]): boolean {
    return this.authorsOf(chatId, rows).some((author) => this.standing(author) === 'new' || !this.recordOf(author))
  }

  /** Who wrote `rows` and reacted to them, as far as their chat keys are open. */
  private authorsOf(chatId: string, rows: readonly GroupMessageRow[]): KeyVersionOf[] {
    return rows.flatMap((row) => [this.senderOf(chatId, row) ?? [], ...row.reactions.map((one) => this.authorOf(chatId, one.keyId, one.actorUri) ?? [])].flat())
  }

  /** Who wrote `row`, with the version of their keys that its chat key names. */
  private senderOf(chatId: string, row: GroupMessageRow): KeyVersionOf | null {
    return row.keyId === null ? null : this.authorOf(chatId, row.keyId, row.senderUri)
  }

  private authorOf(chatId: string, keyId: string, actor: string): KeyVersionOf | null {
    const envelope = this.openedOf(chatId).get(keyId)?.envelope
    const author = envelope?.members.find((one) => one.member === actor)
    return author ? { actor, keyVersion: author.keyVersion } : null
  }

  /** Opens keys made by people this device goes by: who has its owner's word, or that of a key it opened before. */
  private async open(chat: GroupChat, items: GroupKeyItem[]) {
    const opened = this.openedOf(chat.id)
    const vouched = this.vouchedIn(chat.id)
    const unverifiedKeyIds = new Set<string>()
    const changed = new Map<string, AccountRecord>()
    let waiting = items.flatMap((item) => {
      const read = orNull(() => ({ envelope: groupKeyFromJson(item.envelope), wrap: groupWrapFromJson(item.wrap) }))
      return read && !opened.has(read.envelope.keyId) ? read : []
    })
    const creatorOf = ({ creator, creatorKeyVersion }: GroupKeyEnvelope) => ({ actor: creator, keyVersion: creatorKeyVersion })
    await this.load(
      chat.id,
      waiting.map(({ envelope }) => creatorOf(envelope)),
    )
    // One key may name who made another: again while there is something new.
    for (let before = -1; waiting.length > 0 && before !== waiting.length; ) {
      before = waiting.length
      const creators = waiting.map(({ envelope }) => creatorOf(envelope))
      await this.meet(chat.id, creators.filter((creator) => vouched.has(nameOf(creator))))
      const left: typeof waiting = []
      for (const item of waiting) {
        const { envelope, wrap } = item
        const creator = creatorOf(envelope)
        const standing = this.standing(creator)
        if (standing !== 'trusted') {
          if (standing === 'changed') {
            unverifiedKeyIds.add(envelope.keyId)
            changed.set(nameOf(creator), this.recordOf(creator)!)
          } else left.push(item)
          continue
        }
        try {
          const creatorRecord = this.recordOf(creator)!
          const chatKey = await openGroupKey(envelope, wrap, { groupId: chat.groupId, self: this.device.holder, creatorRecord })
          opened.set(envelope.keyId, { envelope, chatKey })
          for (const { member, keyVersion } of envelope.members) if (member !== envelope.creator) vouched.add(nameOf({ actor: member, keyVersion }))
        } catch (error) {
          // Not for these keys, or not what it says it is: unusable, not fatal.
          if (!(error instanceof E2eeError)) throw error
        }
      }
      waiting = left
      // Made by people this person has never met: the owner's word says whether they are in.
      if (left.length === before && !this.rosters.has(chat.id)) {
        await this.roster(chat.id)
        before = -1
      }
    }
    return { unverifiedKeyIds, changed }
  }

  /** The opened key for exactly these members, the one every device picks. */
  private picked(roster: GroupRoster): OpenedKey | null {
    const envelopes = this.envelopesOf(roster.chat.id).filter((envelope) => envelope.roster === roster.number)
    const picked = pickGroupKey(
      envelopes,
      roster.members.map(({ record }) => ({ member: record.actor, keyVersion: record.keyVersion })),
    )
    return picked && this.openedOf(roster.chat.id).get(picked.keyId)!
  }

  /** The key to send with, made and posted if there is none. Throws while the list of members doesn't hold. */
  private async sendKey(roster: GroupRoster): Promise<OpenedKey> {
    const { chat } = roster
    if (!this.picked(roster) && roster.forged.length === 0 && roster.changed.length === 0)
      await this.open(chat, (await this.server.groupKeysOf(chat.id)).items)
    const envelopes = this.envelopesOf(chat.id)
    if (
      roster.forged.length > 0 ||
      // Keys opened since may show that someone went, or that the server shows an older list.
      roster.members.some(({ invite }) => invite && inviteSpent(invite, envelopes)) ||
      envelopes.some((envelope) => envelope.roster > roster.number)
    )
      throw new ForgedRosterError()
    if (roster.changed.length > 0) throw new KeysChangedError(roster.changed[0])
    const picked = this.picked(roster)
    if (picked) return picked
    const made = await createGroupKey({
      groupId: chat.groupId,
      creator: this.device.holder,
      roster: roster.number,
      members: roster.members.map((member) => member.record),
    })
    await this.server.postGroupKey(chat.id, { envelope: groupKeyToJson(made.envelope), wraps: made.wraps.map(groupWrapToJson) })
    const key = { envelope: made.envelope, chatKey: made.chatKey }
    this.openedOf(chat.id).set(made.envelope.keyId, key)
    // Not waited for: who opens the group next does it, should this fail.
    void this.carry(chat, key).catch(() => undefined)
    return key
  }

  /**
   * Runs `attempt` with the key for the members there are now, and again
   * with a new one while the server says they changed meanwhile. The list
   * read last is tried first; one that doesn't hold is read again before
   * anyone is told.
   */
  private async withKey<T>(chat: GroupChat, attempt: (key: OpenedKey, roster: GroupRoster) => Promise<T>): Promise<T> {
    const known = this.rosters.get(chat.id)
    let roster = known ?? (await this.roster(chat.id))
    let fresh = !known
    for (let tries = 1; ; ) {
      try {
        return await attempt(await this.sendKey(roster), roster)
      } catch (error) {
        const doubtful = !fresh && (error instanceof ForgedRosterError || error instanceof KeysChangedError)
        if (!doubtful && (!isStale(error) || tries === TRIES)) throw error
        if (!doubtful) tries++
        roster = await this.roster(chat.id)
        fresh = true
      }
    }
  }

  // The name and picture

  /**
   * The group's name and picture, as its owner signed them; null while
   * this device can't tell (their keys changed, or it has no key yet).
   * Never an older one than it showed before.
   */
  async profile(chat: GroupChat): Promise<GroupProfile | null> {
    const known = this.names.get(chat.id)
    const from = chat.profile ? `${chat.profile.keyId} ${chat.profile.number}` : (chat.invite?.invite.signature ?? null)
    if (from === null || from === known?.from || !isGroupIdOf(chat.groupId, chat.owner.url)) return known?.profile ?? null
    const read = chat.profile ? await this.openNamed(chat) : await this.openInvited(chat)
    // Not `known`: a newer one may have been read, or given, meanwhile.
    if (read && read.number >= (this.names.get(chat.id)?.number ?? 0)) this.names.set(chat.id, { ...read, from })
    return this.names.get(chat.id)?.profile ?? null
  }

  private async openNamed(chat: GroupChat): Promise<OpenedGroupProfile | null> {
    const { ciphertext, key, records } = await this.server.groupProfileOf(chat.id)
    const { keyId } = key.envelope
    for (const view of records) this.take(view)
    if (!this.openedOf(chat.id).has(keyId)) await this.open(chat, [key])
    const chatKey = this.openedOf(chat.id).get(keyId)?.chatKey
    if (!chatKey) return null
    return this.signedByOwner(chat, (recordOf) =>
      openGroupProfile({ groupId: chat.groupId, chatKey, keyId, owner: chat.owner.url, recordOf, ciphertext: fromBase64Url(ciphertext) }),
    )
  }

  private openInvited(chat: GroupChat): Promise<OpenedGroupProfile | null> {
    const sealed = fromBase64Url(chat.invite!.profile)
    return this.signedByOwner(chat, (recordOf) =>
      openInviteProfile({ groupId: chat.groupId, self: this.device.holder, owner: chat.owner.url, recordOf, sealed }),
    )
  }

  /** What `open` reads, once the keys of the owner that it names are read: only it says which. */
  private async signedByOwner(
    chat: GroupChat,
    open: (recordOf: (keyVersion: number) => AccountRecord | undefined) => Promise<OpenedGroupProfile>,
  ): Promise<OpenedGroupProfile | null> {
    const owner = chat.owner.url
    let named: number | null = null
    const recordOf = (keyVersion: number) => {
      named = keyVersion
      const of = { actor: owner, keyVersion }
      // The owner's own from before they started over: only they are misled if it isn't.
      return this.standing(of) === 'trusted' || owner === this.actor ? this.recordOf(of) : undefined
    }
    try {
      return await open(recordOf)
    } catch (error) {
      if (!(error instanceof E2eeError)) throw error
      if (named === null) return null
    }
    const of = { actor: owner, keyVersion: named }
    await this.load(chat.id, [of])
    await this.meet(chat.id, [of])
    try {
      return await open(recordOf)
    } catch (error) {
      if (!(error instanceof E2eeError)) throw error
      return null
    }
  }

  /** Passes the name on to a key that lacks it. */
  private async carry(chat: GroupChat, { envelope: { keyId }, chatKey }: OpenedKey): Promise<void> {
    if (this.names.get(chat.id)?.number !== chat.profileNumber) await this.profile(chat)
    const known = this.names.get(chat.id)
    if (known?.number !== chat.profileNumber) return
    const ciphertext = await sealGroupProfile({ groupId: chat.groupId, chatKey, keyId, signed: known.signed })
    await this.server.putGroupProfile(chat.id, { keyId, number: known.number, renames: false, ciphertext: toBase64Url(ciphertext) })
  }

  /** The same, when the group is opened: whoever made the key may not have got to it. */
  async carryName(chat: GroupChat): Promise<void> {
    const roster = this.rosters.get(chat.id) ?? (await this.roster(chat.id))
    if (!this.picked(roster)) await this.open(chat, (await this.server.groupKeysOf(chat.id)).items)
    const key = this.picked(roster)
    if (key && chat.profile?.keyId !== key.envelope.keyId) await this.carry(chat, key)
  }

  // What the person does

  /** A new group of this person's, with nobody else in it yet. */
  async create(profile: GroupProfile): Promise<GroupChat> {
    const owner = this.device.holder
    const groupId = makeGroupId(this.actor)
    const made = await createGroupKey({ groupId, creator: owner, roster: 1, members: [this.device.record] })
    const { keyId } = made.envelope
    const signed = signGroupProfile({ groupId, owner, number: 1, profile })
    const sealed = await sealGroupProfile({ groupId, chatKey: made.chatKey, keyId, signed })
    const chat = await this.server.createGroupChat({
      groupId,
      key: { envelope: groupKeyToJson(made.envelope), wraps: made.wraps.map(groupWrapToJson) },
      profile: toBase64Url(sealed),
    })
    this.openedOf(chat.id).set(keyId, { envelope: made.envelope, chatKey: made.chatKey })
    this.names.set(chat.id, { signed, number: 1, profile, from: `${keyId} 1` })
    return chat
  }

  /** The owner's new name and picture for the group. */
  async rename(chat: GroupChat, profile: GroupProfile): Promise<void> {
    if (chat.owner.url !== this.actor) throw new Error('Only the owner renames a group')
    await this.withKey(chat, async ({ envelope: { keyId }, chatKey }, roster) => {
      const { groupId } = roster.chat
      const number = roster.chat.profileNumber + 1
      const signed = signGroupProfile({ groupId, owner: this.device.holder, number, profile })
      const ciphertext = await sealGroupProfile({ groupId, chatKey, keyId, signed })
      await this.server.putGroupProfile(chat.id, { keyId, number, renames: true, ciphertext: toBase64Url(ciphertext) })
      this.names.set(chat.id, { signed, number, profile, from: `${keyId} ${number}` })
    })
    // The next one counts from this one.
    this.rosters.delete(chat.id)
  }

  /** The owner invites someone, with the keys they have now. */
  async invite(chat: GroupChat, who: ActorSummary): Promise<void> {
    if (!who.handle) throw new Error('Someone without an address cannot be invited')
    const { record, standing } = await this.device.lookup(who.handle, who.url)
    if (standing === 'changed') throw new KeysChangedError(record)
    const { groupId } = chat
    const owner = this.device.holder
    for (let tries = 1; ; tries++) {
      const roster = await this.roster(chat.id)
      await this.profile(roster.chat)
      const named = this.names.get(chat.id)
      if (!named) throw new NoGroupNameError()
      // Signed before the owner started over: the person may know only the keys of now.
      const signed =
        named.signed.ownerKeyVersion === owner.keyVersion ? named.signed : signGroupProfile({ groupId, owner, number: named.number, profile: named.profile })
      const invite = signGroupInvite({ groupId, owner, member: record, roster: roster.number })
      const profile = toBase64Url(await sealInviteProfile({ groupId, member: record, signed }))
      try {
        return await this.server.inviteToGroup(chat.id, { username: who.handle, invite: groupInviteToJson(invite), profile })
      } catch (error) {
        if (!isStale(error) || tries === TRIES) throw error
      }
    }
  }

  /** Joins a group the person is invited to, if its owner signed that for these very keys. */
  async join(chat: GroupChat): Promise<GroupChat> {
    const invite = chat.invite && orNull(() => groupInviteFromJson(chat.invite!.invite))
    if (!invite || !isGroupIdOf(chat.groupId, chat.owner.url)) throw new ForgedRosterError()
    const owner = { actor: chat.owner.url, keyVersion: invite.ownerKeyVersion }
    await this.load(chat.id, [owner])
    if (!this.isInvited(chat, this.device.record, invite)) throw new ForgedRosterError()
    if (this.standing(owner) === 'changed') throw new KeysChangedError(this.recordOf(owner)!)
    await this.meet(chat.id, [owner])
    return this.server.joinGroupChat(chat.id)
  }

  /** Leaves the group, or declines its invitation: whichever `chat` says. */
  async leave(chat: GroupChat): Promise<void> {
    try {
      // From what this device knows: a group's server that is silent can't
      // be asked who is in it, and leaving doesn't wait for it.
      const proof = chat.state === 'invited' ? null : this.departure(chat, this.actor, this.device.keyVersion)
      await this.server.departFromGroup(chat.id, { memberId: null, proof })
      this.rosters.delete(chat.id)
    } catch (error) {
      if (!isStale(error)) throw error
      await this.depart(chat, this.actor, chat.state)
    }
  }

  /** The owner takes someone out, or takes their invitation back: `seen` is how they were shown when the owner chose that. */
  remove(chat: GroupChat, actor: string, seen: GroupMember['state']): Promise<void> {
    return this.depart(chat, actor, seen)
  }

  private departure(chat: GroupChat, member: string, memberKeyVersion: number) {
    return groupDepartureToJson(signGroupDeparture({ groupId: chat.groupId, by: this.device.holder, member, memberKeyVersion }))
  }

  /** Throws `MembershipChangedError` rather than do the one when the other was asked for. */
  private async depart(chat: GroupChat, actor: string, seen: GroupMember['state']): Promise<void> {
    for (let tries = 1; ; tries++) {
      const { members } = await this.server.groupChatById(chat.id)
      const member = members.find((one) => one.actor.url === actor)
      // Gone already.
      if (!member) return
      if (member.state !== seen) throw new MembershipChangedError(actor === this.actor, member.state)
      const proof = member.state === 'invited' ? null : this.departure(chat, actor, member.keyVersion)
      try {
        await this.server.departFromGroup(chat.id, { memberId: member.actor.id, proof })
        this.rosters.delete(chat.id)
        return
      } catch (error) {
        if (!isStale(error) || tries === TRIES) throw error
      }
    }
  }

  /**
   * Sends `text` under the key for the members there are now, with the
   * same `clientId` however often they change meanwhile. Throws
   * `KeysChangedError` for the person to accept someone's keys first,
   * `ForgedRosterError` when the list of members isn't the owner's.
   */
  async send(
    chat: GroupChat,
    {
      sticker,
      text,
      files,
      attachmentIds,
      clientId,
    }: { sticker?: StickerPayload['sticker']; text: string; files: AttachmentRef[]; attachmentIds: string[]; clientId: string },
  ): Promise<{ row: GroupMessageRow; payload: TextPayload | StickerPayload }> {
    return this.withKey(chat, async ({ envelope: { keyId }, chatKey }) => {
      const sentAt = new Date().toISOString()
      const payload: TextPayload | StickerPayload = sticker
        ? { v: 1, type: 'sticker', sticker, sentAt }
        : { v: 1, type: 'text', text, sentAt, attachments: files }
      const sealed = await encryptGroupMessage({ groupId: chat.groupId, chatKey, keyId, clientId, sender: this.device.holder, payload })
      const row = await this.server.postGroupMessage(chat.id, { clientId, keyId, ciphertext: toBase64Url(sealed), attachmentIds })
      return { row, payload }
    })
  }

  /** Reacts to a message with `emoji`, in place of what this person gave before: its reactions now. */
  react(chat: GroupChat, row: GroupMessageRow, emoji: string): Promise<GroupReactionList> {
    return this.withKey(chat, async ({ envelope: { keyId }, chatKey }) => {
      const sealed = await encryptGroupReaction({
        ...this.reactionPlace(chat, row, { keyId, chatKey }),
        reactor: this.device.holder,
        emoji,
        sentAt: new Date().toISOString(),
      })
      return this.server.reactToGroupMessage(chat.id, row.id, { keyId, ciphertext: toBase64Url(sealed) })
    })
  }

  private reactionPlace(chat: GroupChat, row: GroupMessageRow, key: { keyId: string; chatKey: Uint8Array }) {
    if (row.clientId === null) throw new E2eeError('invalid_input', 'Only messages take reactions')
    return { groupId: chat.groupId, ...key, messageSender: row.senderUri, messageClientId: row.clientId }
  }

  /** The reactions to `row` that this device can read, and that who they name did give. */
  async readReactions(chat: GroupChat, row: GroupMessageRow, keys: GroupKeys): Promise<ShownReaction[]> {
    const shown: ShownReaction[] = []
    for (const { actorUri, keyId, ciphertext } of row.reactions) {
      const key = keys.keys.get(keyId)
      const reactor = this.authorOf(chat.id, keyId, actorUri)
      if (!key || !reactor || this.standing(reactor) !== 'trusted') continue
      try {
        const { emoji } = await decryptGroupReaction({
          ...this.reactionPlace(chat, row, { keyId, chatKey: key.chatKey }),
          reactorRecord: this.recordOf(reactor)!,
          ciphertext: fromBase64Url(ciphertext),
        })
        shown.push({ emoji, mine: actorUri === this.actor, actorUri })
      } catch (error) {
        if (!(error instanceof E2eeError)) throw error
      }
    }
    return shown
  }

  // What others did

  /** What a message says, with the keys `keysFor()` gave. Never text that its sender didn't sign. */
  async read(chat: GroupChat, row: GroupMessageRow, keys: GroupKeys): Promise<Readout> {
    if (row.ciphertext === null || row.deletedAt !== null) return { status: 'deleted' }
    if (row.keyId === null || row.clientId === null || row.retention !== null) return { status: 'unreadable' }
    const key = keys.keys.get(row.keyId)
    if (!key) return { status: keys.unverifiedKeyIds.has(row.keyId) ? 'unverified' : 'unreadable' }
    const sender = this.senderOf(chat.id, row)
    const standing = sender && this.standing(sender)
    if (standing === 'changed') return { status: 'unverified' }
    if (!sender || standing !== 'trusted') return { status: 'unreadable' }
    try {
      const payload = await decryptGroupMessage({
        groupId: chat.groupId,
        chatKey: key.chatKey,
        keyId: row.keyId,
        clientId: row.clientId,
        senderRecord: this.recordOf(sender)!,
        ciphertext: fromBase64Url(row.ciphertext),
      })
      return { status: 'ok', payload }
    } catch (error) {
      if (!(error instanceof E2eeError)) throw error
      return { status: 'unreadable' }
    }
  }

  /**
   * Whether a line about someone who went is signed: by them, or by the
   * owner who removed them. The server may take people out by itself, and
   * then nobody can say who did.
   */
  async proven(chat: GroupChat, row: GroupMessageRow): Promise<boolean> {
    const { event } = row
    if (event?.kind !== 'left' && event?.kind !== 'removed') return true
    const proof = event.proof && orNull(() => groupDepartureFromJson(event.proof))
    if (!proof || proof.by !== row.senderUri || proof.member !== (event.kind === 'left' ? row.senderUri : event.subjectUri)) return false
    if (event.kind === 'removed' && proof.by !== chat.owner.url) return false
    const by = { actor: proof.by, keyVersion: proof.byKeyVersion }
    await this.load(chat.id, [by])
    const byRecord = this.standing(by) === 'trusted' ? this.recordOf(by) : undefined
    return !!byRecord && verifyGroupDeparture(proof, { groupId: chat.groupId, byRecord })
  }
}

const devices = new WeakMap<Device, GroupDevice>()

/** `device` in group chats: one, however many screens ask. */
export function groupDeviceOf(device: Device): GroupDevice {
  const known = devices.get(device) ?? new GroupDevice(device)
  devices.set(device, known)
  return known
}
