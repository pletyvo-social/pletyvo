import { ApiError } from '@pletyvo/api-client/api'
import {
  type AccountKeys,
  type AccountRecord,
  accountRecordFromJson,
  accountRecordToJson,
  buildAccountRecord,
  type ChatKeyEnvelope,
  classifyRecord,
  createChatKey,
  decryptMessage,
  decryptReaction,
  deriveAccountKeys,
  E2eeError,
  encryptMessage,
  encryptReaction,
  envelopeFromJson,
  envelopeToJson,
  equalBytes,
  formatRecoveryKey,
  fromBase64Url,
  generateRecoveryKey,
  generateRootSecret,
  type KeyHolder,
  makeTrustMark,
  openChatKey,
  pickSendKey,
  type RecordStanding,
  safetyCode,
  sealRoot,
  type AttachmentRef,
  type MessagePayload,
  type RetentionPayload,
  type StickerPayload,
  type TextPayload,
  toBase64Url,
  type TrustMark,
  verifyAccountRecord,
} from '@pletyvo/e2ee'
import type { Conversation, MessageReactionList, MessageRow, TrustMarkJson } from '@pletyvo/types'
import * as http from '../messages/api'
import { retentionMinutes } from '../messages/retention'

/**
 * Whether the server took `row` as its sender wrote `payload`: a change of
 * retention with the value sealed in it, anything else with none.
 */
export function takenAsWritten(row: Pick<MessageRow, 'retention'>, payload: MessagePayload): boolean {
  const told = retentionMinutes(row.retention)
  return payload.type === 'retention' ? told !== null && told === retentionMinutes(payload.value) : row.retention === null
}

/** The routes a device calls: the API, or a fake one in tests. */
export type DeviceServer = Pick<
  typeof http,
  'keyRecordOf' | 'putTrustMark' | 'chatKeysOf' | 'postChatKey' | 'postMessage' | 'availableStickerIds' | 'reactToMessage'
>

/** A reaction as this device read it. */
export type ShownReaction = { emoji: string; mine: boolean; /** Who gave it, in a group. */ actorUri?: string }

/*
 * One device of a person's: what the web app does with encrypted messages,
 * following the reference client (apps/backend/test/support/e2ee-device.ts)
 * call by call. The server is the party it does not trust: every record is
 * verified and classified against the person's trust marks, every chat key
 * is opened only with a record this device goes by, and nothing that did
 * not decrypt is ever returned as text. Where the reference client goes on
 * by itself after someone's keys changed, this one stops and lets the
 * person decide (`KeysChangedError`).
 */

/** What a device keeps to itself; none of it is ever sent as it is. */
export type Secrets = {
  root: Uint8Array
  keys: AccountKeys
  keyVersion: number
  /** Public, and kept as signed: signing again gives other bytes. */
  record: AccountRecord
}

/** Someone's keys are not the ones this person's devices accepted: the person decides. */
export class KeysChangedError extends Error {
  readonly record: AccountRecord
  constructor(record: AccountRecord) {
    super('Their keys changed')
    this.name = 'KeysChangedError'
    this.record = record
  }
}

/** The server answered a record that does not verify, or is of someone else. */
export class ForgedRecordError extends Error {
  constructor() {
    super('The server answered a record that does not verify')
    this.name = 'ForgedRecordError'
  }
}

/** This device's own keys were replaced (a reset on another device). */
export class OwnKeysReplacedError extends Error {
  constructor() {
    super('This device holds keys that were replaced')
    this.name = 'OwnKeysReplacedError'
  }
}

const isStale = (error: unknown) => error instanceof ApiError && error.code === 'E2EE_KEY_VERSION_STALE'

const marksFrom = (marks: TrustMarkJson[]): TrustMark[] =>
  marks.map(({ keyVersion, mark }) => ({ keyVersion, mark: fromBase64Url(mark) }))

/**
 * New keys for `actor`: the secrets this device keeps, the recovery key to
 * show once, and the body of `PUT /e2ee/account` (public record, and the
 * root sealed under the recovery key).
 */
export async function newAccount(actor: string, keyVersion: number, replacesKeyVersion: number | null) {
  const root = generateRootSecret()
  const keys = deriveAccountKeys(root)
  const record = buildAccountRecord(keys, actor, keyVersion)
  const { recoveryKeyText, recovery } = await sealUnderNewRecoveryKey(root, actor, keyVersion)
  const secrets: Secrets = { root, keys, keyVersion, record }
  return { secrets, recoveryKeyText, body: { record: accountRecordToJson(record), recovery, replacesKeyVersion } }
}

/** The root sealed under a new recovery key, and that key as text to show once. */
export async function sealUnderNewRecoveryKey(root: Uint8Array, actor: string, keyVersion: number) {
  const recoveryKey = generateRecoveryKey()
  const sealed = await sealRoot(root, recoveryKey, actor, keyVersion)
  return {
    recoveryKeyText: formatRecoveryKey(recoveryKey),
    recovery: { salt: toBase64Url(sealed.salt), bundle: toBase64Url(sealed.bundle) },
  }
}

/**
 * The secrets of `root`, if `record` is theirs: signed over `actor`, of
 * the keys the root derives. Null when the server shows a record of other
 * keys (or a forged one): then neither the root nor the record is trusted.
 */
export function secretsFor(root: Uint8Array, record: AccountRecord, actor: string): Secrets | null {
  const keys = deriveAccountKeys(root)
  if (
    record.actor !== actor ||
    !verifyAccountRecord(record) ||
    !equalBytes(record.signingKey, keys.signing.publicKey) ||
    !equalBytes(record.encryptionKey, keys.encryption.publicKey)
  )
    return null
  return { root, keys, keyVersion: record.keyVersion, record }
}

/** A chat key this device verified and opened. */
type OpenedKey = { envelope: ChatKeyEnvelope; chatKey: Uint8Array }

/** A conversation's chat keys as this device can use them. */
export type ChatKeys = {
  keys: Map<string, OpenedKey>
  /**
   * Named by messages, not here yet: they come from the other person's
   * server. Also keys that are here without the record they are signed
   * under: they can't be checked yet, and are asked for again.
   */
  missingKeyIds: Set<string>
  /** Keys whose creator's record is one this person's devices haven't accepted. */
  unverifiedKeyIds: Set<string>
  /** The other person's record that changed, when a key came under it. */
  changed: AccountRecord | null
}

/** What a message row says on this device. */
export type Readout =
  | { status: 'ok'; payload: MessagePayload }
  | { status: 'deleted' }
  /** Its chat key hasn't come yet. */
  | { status: 'waiting' }
  /** Its chat key is under keys this person hasn't accepted (changed). */
  | { status: 'unverified' }
  /** It doesn't open: never shown as text. */
  | { status: 'unreadable' }
  /** No message, but a line about a group. `proven`: signed by who did it, where that takes a signature. */
  | { status: 'line'; proven: boolean }

export class Device {
  /** Other people's records this device accepted, by actor URI: the newest of each. */
  private readonly records = new Map<string, AccountRecord>()
  /** Chat keys opened so far, per conversation, by key id. */
  private readonly opened = new Map<string, Map<string, OpenedKey>>()

  /** The person's actor URI, as the server names it. */
  readonly actor: string
  private readonly secrets: Secrets
  private readonly server: DeviceServer

  constructor(actor: string, secrets: Secrets, server: DeviceServer = http) {
    this.actor = actor
    this.secrets = secrets
    this.server = server
  }

  get keyVersion(): number {
    return this.secrets.keyVersion
  }

  get keys(): AccountKeys {
    return this.secrets.keys
  }

  get root(): Uint8Array {
    return this.secrets.root
  }

  /** The person's public record, as this device signed or checked it. */
  get record(): AccountRecord {
    return this.secrets.record
  }

  /** Whose keys to sign and open with. */
  get holder(): KeyHolder {
    return { actor: this.actor, keyVersion: this.keyVersion, keys: this.keys }
  }

  /** The record of `actor` this device goes by, if it accepted one. */
  acceptedRecordOf(actor: string): AccountRecord | undefined {
    return this.records.get(actor)
  }

  /**
   * Someone's current record, its signature verified, and where it stands
   * with this person's devices. A first contact is accepted and marked, so
   * every device of theirs knows it from then on. A changed one waits for
   * the person (`trust()`). `actor`, when known, is who it must be of.
   */
  async lookup(handle: string, actor?: string): Promise<{ record: AccountRecord; standing: RecordStanding }> {
    const view = await this.server.keyRecordOf(handle)
    let record: AccountRecord
    try {
      record = accountRecordFromJson(view.record)
    } catch {
      throw new ForgedRecordError()
    }
    if (!verifyAccountRecord(record) || (actor !== undefined && record.actor !== actor)) throw new ForgedRecordError()
    const standing = this.standingOf(record, marksFrom(view.marks))
    if (standing === 'first_contact') await this.trust(handle, record)
    if (standing === 'trusted') this.records.set(record.actor, record)
    return { record, standing }
  }

  /**
   * Where `record` stands by the marks the server answered, and by what
   * this device accepted itself: a server that keeps the marks back can't
   * pass other keys off as a first contact.
   */
  standingOf(record: AccountRecord, marks: TrustMark[]): RecordStanding {
    const standing = classifyRecord(this.keys.trustKey, record, marks)
    const accepted = this.records.get(record.actor)
    if (standing !== 'first_contact' || !accepted) return standing
    const same =
      accepted.keyVersion === record.keyVersion &&
      equalBytes(accepted.signingKey, record.signingKey) &&
      equalBytes(accepted.encryptionKey, record.encryptionKey)
    return same ? 'trusted' : 'changed'
  }

  /** Accepts `record` as that person's: this device's mark, kept by the server. */
  async trust(handle: string, record: AccountRecord): Promise<void> {
    await this.server.putTrustMark(handle, { keyVersion: record.keyVersion, mark: toBase64Url(makeTrustMark(this.keys.trustKey, record)) })
    this.records.set(record.actor, record)
  }

  /** Goes by `record` from now on: its mark was kept some other way (a group's). */
  accepted(record: AccountRecord): void {
    if ((this.records.get(record.actor)?.keyVersion ?? 0) <= record.keyVersion) this.records.set(record.actor, record)
  }

  /** The number the two people compare: null until this device accepted their record. */
  safetyCodeWith(actor: string): string | null {
    const other = this.records.get(actor)
    return other ? safetyCode(this.record, other) : null
  }

  /**
   * Whether this device goes by `record` of a key's creator. Its own: the
   * keys it holds. The other person's: one a device of this person
   * accepted (a mark), or the first ever seen of them, accepted and marked
   * now. A changed one is not, until the person accepts it.
   */
  private async accepts(conversation: Conversation, record: AccountRecord, marks: TrustMark[]): Promise<'yes' | 'no' | 'changed'> {
    if (record.actor === this.actor)
      return record.keyVersion === this.keyVersion && equalBytes(record.signingKey, this.keys.signing.publicKey) ? 'yes' : 'no'
    if (record.actor !== conversation.with.url || !verifyAccountRecord(record) || !conversation.with.handle) return 'no'
    const standing = this.standingOf(record, marks)
    if (standing === 'first_contact') {
      await this.trust(conversation.with.handle, record)
      marks.push({ keyVersion: record.keyVersion, mark: makeTrustMark(this.keys.trustKey, record) })
      return 'yes'
    }
    return standing === 'trusted' ? 'yes' : 'changed'
  }

  /** The conversation's chat keys this device verified and opened. Asked for after the messages. */
  async chatKeys(conversation: Conversation): Promise<ChatKeys> {
    const list = await this.server.chatKeysOf(conversation.id)
    const marks = marksFrom(list.marks)
    const known = this.opened.get(conversation.id) ?? new Map<string, OpenedKey>()
    this.opened.set(conversation.id, known)
    const missingKeyIds = new Set(list.missingKeyIds)
    const unverifiedKeyIds = new Set<string>()
    let changed: AccountRecord | null = null
    for (const item of list.items) {
      const keyId = item.envelope.keyId
      if (known.has(keyId)) continue
      if (item.creatorRecord === null) {
        missingKeyIds.add(keyId)
        continue
      }
      try {
        const envelope = envelopeFromJson(item.envelope)
        const creatorRecord = accountRecordFromJson(item.creatorRecord)
        if (creatorRecord.actor !== envelope.creator || creatorRecord.keyVersion !== envelope.creatorKeyVersion) continue
        const accepted = await this.accepts(conversation, creatorRecord, marks)
        if (accepted === 'changed') {
          unverifiedKeyIds.add(keyId)
          if (!changed || creatorRecord.keyVersion > changed.keyVersion) changed = creatorRecord
          continue
        }
        if (accepted === 'no') continue
        const chatKey = await openChatKey(envelope, { self: this.holder, other: conversation.with.url, creatorRecord })
        known.set(envelope.keyId, { envelope, chatKey })
      } catch (error) {
        // Not for these keys, or not what it says it is: unusable, not fatal.
        if (!(error instanceof E2eeError)) throw error
      }
    }
    return { keys: new Map(known), missingKeyIds, unverifiedKeyIds, changed }
  }

  /** What `row` says, with the keys `chatKeys()` gave. Never text that didn't decrypt. */
  async read(conversation: Conversation, row: MessageRow, keys: ChatKeys): Promise<Readout> {
    if (row.ciphertext === null || row.deletedAt !== null) return { status: 'deleted' }
    // Only the two people write here; the ciphertext is bound to its sender.
    const sender = row.mine ? this.actor : conversation.with.url
    if (row.senderUri !== sender) return { status: 'unreadable' }
    const key = keys.keys.get(row.keyId)
    if (!key) {
      if (keys.missingKeyIds.has(row.keyId)) return { status: 'waiting' }
      if (keys.unverifiedKeyIds.has(row.keyId)) return { status: 'unverified' }
      return { status: 'unreadable' }
    }
    try {
      const payload = await decryptMessage({
        chatKey: key.chatKey,
        keyId: row.keyId,
        clientId: row.clientId,
        sender: row.senderUri,
        ciphertext: fromBase64Url(row.ciphertext),
      })
      // A change of retention shows only as the server applies it: the
      // value the server was told must be the one the sender wrote.
      if (!takenAsWritten(row, payload)) return { status: 'unreadable' }
      return { status: 'ok', payload }
    } catch (error) {
      if (!(error instanceof E2eeError)) throw error
      return { status: 'unreadable' }
    }
  }

  /**
   * The emoji of `row`'s reactions, with the keys `chatKeys()` gave, each
   * under its own key. Drops what doesn't decrypt as that person's on that
   * message, and what isn't from the two people. Never an emoji that
   * didn't decrypt.
   */
  async readReactions(conversation: Conversation, row: MessageRow, keys: ChatKeys): Promise<ShownReaction[]> {
    const shown: ShownReaction[] = []
    for (const reaction of row.reactions) {
      const reactor = reaction.mine ? this.actor : conversation.with.url
      if (reaction.actorUri !== reactor) continue
      const key = keys.keys.get(reaction.keyId)
      if (!key) continue
      try {
        const payload = await decryptReaction({
          chatKey: key.chatKey,
          keyId: reaction.keyId,
          messageSender: row.senderUri,
          messageClientId: row.clientId,
          reactor,
          ciphertext: fromBase64Url(reaction.ciphertext),
        })
        shown.push({ emoji: payload.emoji, mine: reaction.mine })
      } catch (error) {
        if (!(error instanceof E2eeError)) throw error
      }
    }
    return shown
  }

  /**
   * The other person's record this device goes by, read when it has none.
   * Throws `KeysChangedError` when theirs changed and the person hasn't
   * accepted it yet.
   */
  private async otherRecord(conversation: Conversation, fresh: boolean): Promise<AccountRecord> {
    const other = conversation.with
    const known = fresh ? undefined : this.records.get(other.url)
    if (known) return known
    if (!other.handle) throw new ForgedRecordError()
    const { record, standing } = await this.lookup(other.handle, other.url)
    if (standing === 'changed') throw new KeysChangedError(record)
    return record
  }

  /** The key to send with: the one both people's devices pick, or a new one, posted first. */
  private async sendKey(conversation: Conversation, fresh: boolean): Promise<OpenedKey> {
    const other = await this.otherRecord(conversation, fresh)
    const { keys } = await this.chatKeys(conversation)
    const picked = pickSendKey(
      [...keys.values()].map((key) => key.envelope),
      { [this.actor]: this.keyVersion, [other.actor]: other.keyVersion },
    )
    if (picked) return keys.get(picked.keyId)!
    const made = await createChatKey({ creator: this.holder, members: [this.record, other] })
    await this.server.postChatKey(conversation.id, envelopeToJson(made.envelope))
    this.opened.get(conversation.id)?.set(made.envelope.keyId, made)
    return made
  }

  /** `payload` sealed under the conversation's send key. */
  private async seal<P extends MessagePayload>(conversation: Conversation, payload: P, clientId: string, fresh: boolean) {
    const { envelope, chatKey } = await this.sendKey(conversation, fresh)
    const ciphertext = await encryptMessage({ chatKey, keyId: envelope.keyId, clientId, sender: this.actor, payload })
    return { keyId: envelope.keyId, ciphertext: toBase64Url(ciphertext), payload }
  }

  /**
   * Seals what `payload()` makes and posts it with `body`. When the server
   * says the keys in use were replaced, reads the other person's record
   * again and sends once more under a new chat key, with the same
   * `clientId`. Their keys changed: `KeysChangedError`, for the person to
   * accept first. Own keys replaced: `OwnKeysReplacedError`.
   */
  private async post<P extends MessagePayload>(
    conversation: Conversation,
    clientId: string,
    payload: () => P,
    body: { attachmentIds: string[]; retention?: string },
  ): Promise<{ row: MessageRow; payload: P }> {
    const attempt = async (fresh: boolean) => {
      const sealed = await this.seal(conversation, payload(), clientId, fresh)
      // Check every attempt, including a retry after key replacement.
      if (sealed.payload.type === 'sticker' && !(await this.server.availableStickerIds()).has(sealed.payload.sticker.id))
        throw new ApiError(403, 'STICKER_UNAVAILABLE', 'Sticker unavailable')
      const row = await this.server.postMessage(conversation.id, { clientId, keyId: sealed.keyId, ciphertext: sealed.ciphertext, ...body })
      return { row, payload: sealed.payload }
    }
    return this.againIfStale(attempt)
  }

  /**
   * Runs `attempt`, and once more with the other person's record read
   * again when the server says the keys in use were replaced. Their keys
   * changed: `KeysChangedError`. Own keys replaced: `OwnKeysReplacedError`.
   */
  private async againIfStale<T>(attempt: (fresh: boolean) => Promise<T>): Promise<T> {
    try {
      return await attempt(false)
    } catch (error) {
      if (!isStale(error)) throw error
    }
    try {
      return await attempt(true)
    } catch (error) {
      if (isStale(error)) throw new OwnKeysReplacedError()
      throw error
    }
  }

  /**
   * Reacts to `row` with `emoji`, sealed under the conversation's send key
   * (which may be newer than the message's) and bound to the message and
   * to this person. As `send()` when keys were replaced.
   */
  async react(conversation: Conversation, row: MessageRow, emoji: string): Promise<MessageReactionList> {
    return this.againIfStale(async (fresh) => {
      const { envelope, chatKey } = await this.sendKey(conversation, fresh)
      const ciphertext = await encryptReaction({
        chatKey,
        keyId: envelope.keyId,
        messageSender: row.senderUri,
        messageClientId: row.clientId,
        reactor: this.actor,
        emoji,
        sentAt: new Date().toISOString(),
      })
      return this.server.reactToMessage(conversation.id, row.id, { keyId: envelope.keyId, ciphertext: toBase64Url(ciphertext) })
    })
  }

  /**
   * Sends `text` with `files` (already uploaded: `attachmentIds` are their
   * ids here). When the server says the keys in use were replaced, reads
   * the other person's record again and sends once more under a new chat
   * key, with the same `clientId`. Their keys changed: `KeysChangedError`,
   * for the person to accept first. Own keys replaced: `OwnKeysReplacedError`.
   */
  async send(
    conversation: Conversation,
    {
      sticker,
      text,
      files,
      attachmentIds,
      clientId,
    }: { sticker?: StickerPayload['sticker']; text: string; files: AttachmentRef[]; attachmentIds: string[]; clientId: string },
  ): Promise<{ row: MessageRow; payload: TextPayload | StickerPayload }> {
    if (sticker)
      return this.post(conversation, clientId, (): StickerPayload => ({ v: 1, type: 'sticker', sticker, sentAt: new Date().toISOString() }), {
        attachmentIds: [],
      })
    return this.post(
      conversation,
      clientId,
      (): TextPayload => ({ v: 1, type: 'text', text, sentAt: new Date().toISOString(), attachments: files }),
      { attachmentIds },
    )
  }

  /**
   * Changes how long the chat keeps messages (`value`: `0`, `<n>m` or
   * `<n>d`): a message that says so to the other person, with the same
   * value beside it for the server. As `send()` when keys were replaced.
   */
  async sendRetention(
    conversation: Conversation,
    { value, clientId }: { value: string; clientId: string },
  ): Promise<{ row: MessageRow; payload: RetentionPayload }> {
    return this.post(conversation, clientId, (): RetentionPayload => ({ v: 1, type: 'retention', value, sentAt: new Date().toISOString() }), {
      attachmentIds: [],
      retention: value,
    })
  }
}
