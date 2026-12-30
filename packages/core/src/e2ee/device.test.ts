import { ApiError } from '@pletyvo/api-client/api'
import {
  type AccountRecordJson,
  accountRecordFromJson,
  type ChatKeyEnvelopeJson,
  concat,
  deriveAccountKeys,
  E2eeError,
  encodeFields,
  generateRootSecret,
  buildAccountRecord,
  accountRecordToJson,
  hkdf,
  randomBytes,
  seal,
  toBase64Url,
  u32be,
  utf8,
  uuidBytes,
} from '@pletyvo/e2ee'
import type { Conversation, MessageReactionView, MessageRow, SendBody, TrustMarkJson } from '@pletyvo/types'
import { describe, expect, it } from 'vitest'
import { Device, type DeviceServer, ForgedRecordError, KeysChangedError, newAccount, secretsFor } from './device'

const OLENA = 'https://a.example/users/olena'
const TARAS = 'https://b.example/users/taras'
const HANDLES: Record<string, string> = { '@olena@a.example': OLENA, '@taras@b.example': TARAS }
const HANDLE_OF: Record<string, string> = { [OLENA]: '@olena@a.example', [TARAS]: '@taras@b.example' }
const CONVERSATION = 'c0000000-0000-7000-8000-000000000001'

/** What the servers hold, as one: records, marks, the chat's keys and messages. */
class World {
  stickers = new Set<string>()
  records = new Map<string, AccountRecordJson[]>()
  marks = new Map<string, TrustMarkJson[]>()
  envelopes: ChatKeyEnvelopeJson[] = []
  rows: (Omit<MessageRow, 'mine' | 'reactions'> & { from: string })[] = []
  /** Reactions by message id: one per person. */
  reactions = new Map<string, (Omit<MessageReactionView, 'mine'> & { from: string })[]>()
  /** What the server answers for someone's record, when it lies. */
  forged: AccountRecordJson | null = null

  current(actor: string): AccountRecordJson {
    return this.records.get(actor)!.at(-1)!
  }

  publish(actor: string, record: AccountRecordJson) {
    this.records.set(actor, [...(this.records.get(actor) ?? []), record])
  }

  stale(envelope: ChatKeyEnvelopeJson) {
    return envelope.wraps.some((wrap) => this.current(wrap.member).keyVersion !== wrap.keyVersion)
  }

  conversationFor(actor: string): Conversation {
    const other = actor === OLENA ? TARAS : OLENA
    return {
      id: CONVERSATION,
      with: {
        id: other,
        type: 'person',
        username: null,
        handle: HANDLE_OF[other],
        displayName: null,
        verified: false,
        url: other,
        avatar: null,
        persona: null,
      },
      state: 'accepted',
      blockedByMe: false,
      lastMessageId: null,
      lastMessageAt: null,
      unreadCount: 0,
      messageRetention: '90d',
      createdAt: new Date().toISOString(),
    }
  }

  reactionsFor(actor: string, messageId: string): MessageReactionView[] {
    return (this.reactions.get(messageId) ?? []).map(({ from, ...reaction }) => ({ ...reaction, mine: from === actor }))
  }

  rowsFor(actor: string): MessageRow[] {
    return this.rows.map(({ from, ...row }) => ({ ...row, mine: from === actor, reactions: this.reactionsFor(actor, row.id) }))
  }

  /** The routes as `actor` calls them. */
  serverFor(actor: string): DeviceServer {
    const other = actor === OLENA ? TARAS : OLENA
    const stale = () => new ApiError(409, 'E2EE_KEY_VERSION_STALE', 'stale')
    return {
      availableStickerIds: async () => this.stickers,
      keyRecordOf: async (handle) => ({
        record: this.forged ?? this.current(HANDLES[handle]),
        marks: this.marks.get(`${actor}|${HANDLES[handle]}`) ?? [],
      }),
      putTrustMark: async (handle, mark) => {
        const key = `${actor}|${HANDLES[handle]}`
        this.marks.set(key, [...(this.marks.get(key) ?? []).filter((m) => m.keyVersion !== mark.keyVersion), mark])
      },
      chatKeysOf: async () => ({
        items: this.envelopes.map((envelope) => ({
          envelope,
          creatorRecord: this.records.get(envelope.creator)!.find((r) => r.keyVersion === envelope.creatorKeyVersion) ?? null,
        })),
        marks: this.marks.get(`${actor}|${other}`) ?? [],
        missingKeyIds: [...new Set(this.rows.map((row) => row.keyId))].filter((id) => !this.envelopes.some((e) => e.keyId === id)),
      }),
      postChatKey: async (_id, envelope) => {
        if (this.stale(envelope)) throw stale()
        this.envelopes.push(envelope)
        return {}
      },
      postMessage: async (_id, body: SendBody) => {
        const envelope = this.envelopes.find((e) => e.keyId === body.keyId)
        if (!envelope || this.stale(envelope)) throw stale()
        const row = {
          id: crypto.randomUUID(),
          conversationId: CONVERSATION,
          senderUri: actor,
          clientId: body.clientId,
          keyId: body.keyId,
          ciphertext: body.ciphertext,
          attachments: [],
          createdAt: new Date().toISOString(),
          deletedAt: null,
          expiresAt: null,
          retention: body.retention ?? null,
          from: actor,
        }
        this.rows.push(row)
        return { ...row, mine: true, reactions: [] }
      },
      reactToMessage: async (_id, messageId, body) => {
        const envelope = this.envelopes.find((e) => e.keyId === body.keyId)
        if (!envelope || this.stale(envelope)) throw stale()
        const others = (this.reactions.get(messageId) ?? []).filter((r) => r.from !== actor)
        this.reactions.set(messageId, [...others, { from: actor, actorUri: actor, ...body, publishedAt: new Date().toISOString() }])
        return { items: this.reactionsFor(actor, messageId) }
      },
    }
  }

  async device(actor: string, keyVersion = 1): Promise<Device> {
    const { secrets, body } = await newAccount(actor, keyVersion, keyVersion > 1 ? keyVersion - 1 : null)
    this.publish(actor, body.record)
    return new Device(actor, secrets, this.serverFor(actor))
  }
}

async function readAll(world: World, device: Device) {
  const conversation = world.conversationFor(device.actor)
  const keys = await device.chatKeys(conversation)
  const out = []
  for (const row of world.rowsFor(device.actor)) out.push(await device.read(conversation, row, keys))
  return out
}

/** The emoji each row's reactions say to `device`, as `[emoji, mine]`. */
async function reactionsRead(world: World, device: Device) {
  const conversation = world.conversationFor(device.actor)
  const keys = await device.chatKeys(conversation)
  const out = []
  for (const row of world.rowsFor(device.actor)) out.push((await device.readReactions(conversation, row, keys)).map((r) => [r.emoji, r.mine]))
  return out
}

const rowOf = (world: World, device: Device, index: number) => world.rowsFor(device.actor)[index]

const send = (world: World, device: Device, text: string) =>
  device.send(world.conversationFor(device.actor), { text, files: [], attachmentIds: [], clientId: crypto.randomUUID() })

describe('Device', () => {
  it('reads a retention change only when the server names the same value beside it', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    const taras = await world.device(TARAS)
    const sent = await olena.sendRetention(world.conversationFor(OLENA), { value: '7d', clientId: crypto.randomUUID() })
    expect(sent.payload).toMatchObject({ type: 'retention', value: '7d' })
    expect(world.rows[0].retention).toBe('7d')
    const [read] = await readAll(world, taras)
    expect(read).toMatchObject({ status: 'ok', payload: { type: 'retention', value: '7d' } })

    // The same time in other words is the same value.
    world.rows[0].retention = '10080m'
    expect((await readAll(world, taras))[0].status).toBe('ok')
    for (const retention of ['30d', null]) {
      world.rows[0].retention = retention
      expect((await readAll(world, taras))[0].status).toBe('unreadable')
    }
  })

  it('rechecks pack access on each sticker send', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    await world.device(TARAS)
    const sticker = { id: crypto.randomUUID(), caption: 'Cat' }
    const sendSticker = () =>
      olena.send(world.conversationFor(OLENA), { sticker, text: '', files: [], attachmentIds: [], clientId: crypto.randomUUID() })
    world.stickers.add(sticker.id)
    await sendSticker()
    world.stickers.clear()
    await expect(sendSticker()).rejects.toMatchObject({ code: 'STICKER_UNAVAILABLE' })
    expect(world.rows).toHaveLength(1)
  })

  it('never reads a text message on a row that says it changed the retention', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    const taras = await world.device(TARAS)
    await send(world, olena, 'just text')
    world.rows[0].retention = '7d'
    expect((await readAll(world, taras))[0].status).toBe('unreadable')
  })

  it('sends and reads between two people, marking each first contact', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    const taras = await world.device(TARAS)
    await send(world, olena, 'Привіт!')
    await send(world, taras, 'Hi')
    expect(world.marks.get(`${OLENA}|${TARAS}`)).toHaveLength(1)
    expect(world.marks.get(`${TARAS}|${OLENA}`)).toHaveLength(1)
    const read = await readAll(world, taras)
    expect(read.map((r) => (r.status === 'ok' && r.payload.type === 'text' ? r.payload.text : r.status))).toEqual(['Привіт!', 'Hi'])
    expect(world.envelopes).toHaveLength(1)
  })

  it("stops when someone's keys changed, and goes on once the person accepts them", async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    let taras = await world.device(TARAS)
    await send(world, olena, 'before')
    // Taras starts over on a new device: key version 2.
    taras = await world.device(TARAS, 2)
    const error = await send(world, olena, 'after').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(KeysChangedError)
    const record = (error as KeysChangedError).record
    expect(record.keyVersion).toBe(2)
    await olena.trust('@taras@b.example', record)
    await send(world, olena, 'after')
    const read = await readAll(world, taras)
    // What was sent to his old keys stays shut to him.
    expect(read.map((r) => (r.status === 'ok' && r.payload.type === 'text' ? r.payload.text : r.status))).toEqual(['unreadable', 'after'])
  })

  it("doesn't open a key made under someone's changed keys before the person accepts them", async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    await world.device(TARAS)
    await send(world, olena, 'hello')
    const taras = await world.device(TARAS, 2)
    await taras.lookup('@olena@a.example', OLENA)
    await send(world, taras, 'new keys here')
    const keys = await olena.chatKeys(world.conversationFor(OLENA))
    expect(keys.changed?.keyVersion).toBe(2)
    const read = await readAll(world, olena)
    expect(read.map((r) => r.status)).toEqual(['ok', 'unverified'])
  })

  it("waits for a key whose creator's record the server has not got yet, and goes on when it has", async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    await world.device(TARAS)
    await send(world, olena, 'hello')
    const taras = await world.device(TARAS, 2)
    await taras.lookup('@olena@a.example', OLENA)
    await send(world, taras, 'new keys here')
    // Olena's server has the key, and not yet the record it is signed under.
    const second = world.records.get(TARAS)!.pop()!
    expect((await readAll(world, olena)).map((r) => r.status)).toEqual(['ok', 'waiting'])
    world.publish(TARAS, second)
    expect((await readAll(world, olena)).map((r) => r.status)).toEqual(['ok', 'unverified'])
  })

  it("warns of someone's other keys a server answers without the marks, once this device accepted theirs", async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    await world.device(TARAS)
    expect((await olena.lookup('@taras@b.example', TARAS)).standing).toBe('first_contact')
    // Other keys for Taras, and the server keeps Olena's mark back.
    const taras = await world.device(TARAS, 2)
    await taras.lookup('@olena@a.example', OLENA)
    await send(world, taras, 'new keys here')
    world.marks.set(`${OLENA}|${TARAS}`, [])

    expect((await olena.lookup('@taras@b.example', TARAS)).standing).toBe('changed')
    const keys = await olena.chatKeys(world.conversationFor(OLENA))
    expect(keys.changed?.keyVersion).toBe(2)
    expect(world.marks.get(`${OLENA}|${TARAS}`)).toEqual([])
  })

  it('refuses a record that does not verify', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    await world.device(TARAS)
    const forged = { ...world.current(TARAS) }
    const other = buildAccountRecord(deriveAccountKeys(generateRootSecret()), TARAS, 1)
    forged.encryptionKey = accountRecordToJson(other).encryptionKey
    world.forged = forged
    await expect(olena.lookup('@taras@b.example', TARAS)).rejects.toBeInstanceOf(ForgedRecordError)
    // A good record of someone else, where Taras's should be.
    world.forged = world.current(OLENA)
    await expect(olena.lookup('@taras@b.example', TARAS)).rejects.toBeInstanceOf(ForgedRecordError)
  })

  it('never reads a message the server moved to another sender, or one whose key has not come', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    const taras = await world.device(TARAS)
    await send(world, olena, 'mine')
    // Olena's message, shown as Taras's.
    world.rows[0].from = TARAS
    world.rows[0].senderUri = TARAS
    // One under a key that hasn't come, one whose sender isn't who wrote it, one deleted.
    world.rows.push({ ...world.rows[0], id: crypto.randomUUID(), keyId: crypto.randomUUID() })
    world.rows.push({ ...world.rows[0], id: crypto.randomUUID(), senderUri: 'https://c.example/users/mallory' })
    world.rows.push({ ...world.rows[0], id: crypto.randomUUID(), ciphertext: null, deletedAt: new Date().toISOString() })
    expect((await readAll(world, olena)).map((r) => r.status)).toEqual(['unreadable', 'waiting', 'unreadable', 'deleted'])
    expect((await readAll(world, taras)).map((r) => r.status)).toEqual(['unreadable', 'waiting', 'unreadable', 'deleted'])
  })

  it('trusts its own record only when it is of the keys its root derives', async () => {
    const { secrets, body } = await newAccount(OLENA, 1, null)
    const record = accountRecordFromJson(body.record)
    expect(secretsFor(secrets.root, record, OLENA)).not.toBeNull()
    expect(secretsFor(generateRootSecret(), record, OLENA), 'another root').toBeNull()
    expect(secretsFor(secrets.root, record, TARAS), 'signed over another actor').toBeNull()
  })

  it('gives both people the same safety code once each accepted the other', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    const taras = await world.device(TARAS)
    expect(olena.safetyCodeWith(TARAS)).toBeNull()
    await olena.lookup('@taras@b.example', TARAS)
    await taras.lookup('@olena@a.example', OLENA)
    expect(olena.safetyCodeWith(TARAS)).toMatch(/^(\d{5} ){11}\d{5}$/)
    expect(olena.safetyCodeWith(TARAS)).toBe(taras.safetyCodeWith(OLENA))
  })

  it('reacts to a message, and both people read who gave which emoji', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    const taras = await world.device(TARAS)
    await send(world, olena, 'Привіт!')
    const answered = await taras.react(world.conversationFor(TARAS), rowOf(world, taras, 0), '🔥')
    expect(answered.items).toHaveLength(1)
    await olena.react(world.conversationFor(OLENA), rowOf(world, olena, 0), '❤️')
    expect(await reactionsRead(world, taras)).toEqual([
      [
        ['🔥', true],
        ['❤️', false],
      ],
    ])
    expect(await reactionsRead(world, olena)).toEqual([
      [
        ['🔥', false],
        ['❤️', true],
      ],
    ])
    // The server sees one ciphertext of one size, whatever the emoji.
    expect(new Set(world.reactions.get(world.rows[0].id)!.map((r) => r.ciphertext.length)).size).toBe(1)
  })

  it('reads a reaction under a newer chat key than its message', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    await world.device(TARAS)
    await send(world, olena, 'before')
    // Taras starts over: his reaction goes under a new chat key.
    const taras = await world.device(TARAS, 2)
    await taras.lookup('@olena@a.example', OLENA)
    await taras.react(world.conversationFor(TARAS), rowOf(world, taras, 0), '👍')
    const reaction = world.reactions.get(world.rows[0].id)![0]
    expect(reaction.keyId).not.toBe(world.rows[0].keyId)
    // Olena reads it once she accepted his new keys, not before.
    expect(await reactionsRead(world, olena)).toEqual([[]])
    await olena.trust('@taras@b.example', accountRecordFromJson(world.current(TARAS)))
    expect(await reactionsRead(world, olena)).toEqual([[['👍', false]]])
  })

  it('never reads a reaction the server moved to another message or person', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    const taras = await world.device(TARAS)
    await send(world, olena, 'one')
    await send(world, olena, 'two')
    await taras.react(world.conversationFor(TARAS), rowOf(world, taras, 0), '😂')
    const [first, second] = world.rows
    const given = world.reactions.get(first.id)![0]
    // On another message; then as Olena's own; then as someone else's.
    world.reactions.set(second.id, [given])
    expect(await reactionsRead(world, olena)).toEqual([[['😂', false]], []])
    world.reactions.set(first.id, [{ ...given, from: OLENA, actorUri: OLENA }])
    world.reactions.set(second.id, [{ ...given, actorUri: 'https://c.example/users/mallory' }])
    expect(await reactionsRead(world, olena)).toEqual([[], []])
  })

  it("stops a reaction when someone's keys changed", async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    const taras = await world.device(TARAS)
    await send(world, olena, 'hello')
    await taras.lookup('@olena@a.example', OLENA)
    // Olena starts over: the key Taras would react under is stale.
    await world.device(OLENA, 2)
    await expect(taras.react(world.conversationFor(TARAS), rowOf(world, taras, 0), '👍')).rejects.toBeInstanceOf(KeysChangedError)
    expect(world.reactions.size).toBe(0)
  })

  it('sends nothing for what is not one emoji', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    const taras = await world.device(TARAS)
    await send(world, olena, 'hello')
    for (const junk of ['', 'nice', '👍👍', '👍 ', ':blob:', '<b>👍</b>', '\u2764', '\u202e👍'])
      await expect(taras.react(world.conversationFor(TARAS), rowOf(world, taras, 0), junk), JSON.stringify(junk)).rejects.toBeInstanceOf(E2eeError)
    expect(world.reactions.size).toBe(0)
  })

  it('shows no reaction the server garbled, nor one a changed client sealed around junk', async () => {
    const world = new World()
    const olena = await world.device(OLENA)
    const taras = await world.device(TARAS)
    await send(world, olena, 'one')
    await send(world, olena, 'two')
    await taras.react(world.conversationFor(TARAS), rowOf(world, taras, 0), '😂')
    const [first, second] = world.rows
    const given = world.reactions.get(first.id)![0]
    const { chatKey } = (await olena.chatKeys(world.conversationFor(OLENA))).keys.get(given.keyId)!
    // Sealed as a reaction is, with the right key, but around `json`.
    const sealedAround = async (json: unknown) => {
      const body = utf8(JSON.stringify(json))
      const padded = new Uint8Array(256)
      padded.set(concat(u32be(body.length), body))
      const label = utf8('pletyvo/e2ee/v1/reaction')
      const key = hkdf(chatKey, encodeFields(utf8(second.senderUri), uuidBytes(second.clientId), utf8(TARAS)), label)
      const aad = encodeFields(label, uuidBytes(given.keyId), utf8(second.senderUri), uuidBytes(second.clientId), utf8(TARAS))
      return toBase64Url(await seal(key, padded, aad))
    }
    const sentAt = new Date().toISOString()
    // The rule this test rides on: the right emoji, sealed so, reads.
    world.reactions.set(second.id, [{ ...given, ciphertext: await sealedAround({ v: 1, type: 'reaction', emoji: '🔥', sentAt }) }])
    expect(await reactionsRead(world, olena)).toEqual([[['😂', false]], [['🔥', false]]])

    for (const ciphertext of [
      'not base64!',
      '',
      toBase64Url(randomBytes(284)),
      toBase64Url(randomBytes(12)),
      ...(await Promise.all(['nice', '🔥🔥', '', ':blob:', '🔥 ', 7, null, ['🔥']].map((emoji) => sealedAround({ v: 1, type: 'reaction', emoji, sentAt })))),
      await sealedAround({ v: 1, type: 'reaction', sentAt }),
    ]) {
      world.reactions.set(second.id, [{ ...given, ciphertext }])
      expect(await reactionsRead(world, olena), ciphertext.slice(0, 16)).toEqual([[['😂', false]], []])
    }
  })
})
