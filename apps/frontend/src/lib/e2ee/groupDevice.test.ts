import {
  accountRecordFromJson,
  createGroupKey,
  encryptGroupMessage,
  groupInviteToJson,
  groupKeyToJson,
  groupWrapToJson,
  signGroupInvite,
  toBase64Url,
} from '@pletyvo/e2ee'
import { describe, expect, it, vi } from 'vitest'
import type { GroupChat } from '../messages/groupApi'
import { KeysChangedError, OwnKeysReplacedError } from './device'
import { ForgedRosterError, type GroupDevice, MembershipChangedError } from './groupDevice'
import { GroupWorld, summaryOf, uriOf } from './groupWorld'

const NAME = { name: 'Плетиво', avatar: null }

/** A group of `names`, the first its owner. */
async function groupOf(...names: string[]) {
  const world = new GroupWorld()
  const devices: GroupDevice[] = []
  for (const name of names) devices.push(await world.join(name))
  const [owner, ...others] = devices
  await owner.create(NAME)
  for (const other of others) await add(world, owner, other)
  return { world, devices }
}

const chatOf = (world: GroupWorld, device: GroupDevice): GroupChat => world.chatFor(device.device.actor)

async function add(world: GroupWorld, owner: GroupDevice, other: GroupDevice) {
  await owner.invite(chatOf(world, owner), summaryOf(other.device.actor))
  await other.join(chatOf(world, other))
}

const send = (world: GroupWorld, device: GroupDevice, text: string, clientId: string = crypto.randomUUID()) =>
  device.send(chatOf(world, device), { text, files: [], attachmentIds: [], clientId })

/** Who reacted to the newest message with what, as `device` reads it. */
async function reactionsRead(world: GroupWorld, device: GroupDevice): Promise<string[]> {
  const rows = world.rowsFor(device.device.actor)
  const row = rows.filter((one) => one.clientId).at(-1)!
  const keys = await device.keysFor(chatOf(world, device), rows)
  const shown = await device.readReactions(chatOf(world, device), row, keys)
  return shown.map((one) => `${one.actorUri?.split('/').at(-1)} ${one.emoji}${one.mine ? ' (mine)' : ''}`)
}
const newest = (world: GroupWorld, device: GroupDevice) => world.rowsFor(device.device.actor).filter((one) => one.clientId).at(-1)!

/** What each row says to `device`: a text, or why it says none; `(kind)` for a line. */
async function read(world: GroupWorld, device: GroupDevice): Promise<string[]> {
  const chat = chatOf(world, device)
  const rows = world.rowsFor(device.device.actor)
  const keys = await device.keysFor(chat, rows)
  const out: string[] = []
  for (const row of rows) {
    if (row.event) {
      out.push(`(${row.event.kind})`)
      continue
    }
    const readout = await device.read(chat, row, keys)
    out.push(readout.status === 'ok' && readout.payload.type === 'text' ? readout.payload.text : readout.status)
  }
  return out
}

describe('GroupDevice', () => {
  it('sends and reads among three people, marking each first contact', async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna')
    const [olena, taras, iryna] = devices
    await send(world, olena, 'Привіт')
    await send(world, taras, 'Вітаю')
    expect((await read(world, iryna)).slice(-2)).toEqual(['Привіт', 'Вітаю'])
    expect((await read(world, olena)).slice(-2)).toEqual(['Привіт', 'Вітаю'])
    // One key for both messages: nobody came or went between them.
    expect(new Set(world.rows.flatMap((row) => row.keyId ?? [])).size).toBe(1)
    expect(world.marks.get(`${uriOf('iryna')}|${uriOf('taras')}`)).toHaveLength(1)
  })

  it('sends files and stickers', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [olena, taras] = devices
    const file = { id: 'a0000000-0000-7000-8000-000000000001', key: toBase64Url(new Uint8Array(32)), name: 'кіт.jpg', type: 'image/jpeg', size: 3 }
    const chat = chatOf(world, olena)
    await olena.send(chat, { text: '', files: [file], attachmentIds: [file.id], clientId: crypto.randomUUID() })
    const sticker = { id: 'b0000000-0000-7000-8000-000000000001', caption: 'Кіт' }
    await olena.send(chat, { sticker, text: '', files: [], attachmentIds: [], clientId: crypto.randomUUID() })
    const rows = world.rowsFor(uriOf('taras')).filter((row) => row.clientId)
    const keys = await taras.keysFor(chatOf(world, taras), rows)
    const read = await Promise.all(rows.map((row) => taras.read(chatOf(world, taras), row, keys)))
    expect(rows[0].attachments).toEqual([{ id: file.id, ref: file.id, size: 100 }])
    expect(read).toMatchObject([
      { status: 'ok', payload: { type: 'text', attachments: [file] } },
      { status: 'ok', payload: { type: 'sticker', sticker } },
    ])
  })

  it('reacts, one emoji each, also under a newer key than the message has', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [olena, taras] = devices
    await send(world, olena, 'Зустріч о 19:00?')
    await taras.react(chatOf(world, taras), newest(world, taras), '🤔')
    await add(world, olena, await world.join('iryna'))
    await taras.react(chatOf(world, taras), newest(world, taras), '👍')
    await olena.react(chatOf(world, olena), newest(world, olena), '🎉')
    expect(await reactionsRead(world, olena)).toEqual(['taras 👍', 'olena 🎉 (mine)'])
    expect(newest(world, olena).reactions[0].keyId).not.toBe(newest(world, olena).keyId)
  })

  it('makes another key for a reaction when the members changed meanwhile', async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna')
    const [olena, taras] = devices
    await send(world, olena, 'Привіт')
    let gone = false
    world.beforeMessage = () => {
      if (!gone) world.drop(uriOf('iryna'))
      gone = true
    }
    await taras.react(chatOf(world, taras), newest(world, taras), '👍')
    expect(await reactionsRead(world, olena)).toEqual(['taras 👍'])
  })

  it('shows no reaction that who it names did not give to this very message', async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna')
    const [olena, taras] = devices
    await send(world, olena, 'Перше')
    await taras.react(chatOf(world, taras), newest(world, taras), '👍')
    const [given] = world.rows.at(-1)!.reactions
    // The server gives it to someone else, then puts it under another message.
    world.rows.at(-1)!.reactions = [{ ...given, actorUri: uriOf('iryna') }]
    expect(await reactionsRead(world, olena)).toEqual([])
    await send(world, olena, 'Друге')
    world.rows.at(-1)!.reactions = [given]
    expect(await reactionsRead(world, olena)).toEqual([])
  })

  it('shows a reaction under changed keys only once the person accepts them', async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna')
    const [olena, , iryna] = devices
    await iryna.roster(world.chatId)
    const taras = await world.join('taras')
    await olena.accept(chatOf(world, olena), [taras.device.record])
    await add(world, olena, taras)
    await send(world, olena, 'З поверненням')
    await taras.react(chatOf(world, taras), newest(world, taras), '👍')
    expect(await reactionsRead(world, iryna)).toEqual([])
    const { changed } = await iryna.keysFor(chatOf(world, iryna), world.rowsFor(uriOf('iryna')))
    expect(changed.map((record) => record.actor)).toEqual([uriOf('taras')])
    await iryna.accept(chatOf(world, iryna), changed)
    expect(await reactionsRead(world, iryna)).toEqual(['taras 👍'])
  })

  it('makes a new key once someone joins and once someone leaves', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [olena, taras] = devices
    await send(world, olena, 'двоє')
    const iryna = await world.join('iryna')
    await add(world, olena, iryna)
    await send(world, olena, 'троє')
    await taras.leave(chatOf(world, taras))
    await send(world, iryna, 'знову двоє')
    const keyIds = world.rows.flatMap((row) => row.keyId ?? [])
    expect(new Set(keyIds).size).toBe(3)
    const last = world.keys.find((key) => key.envelope.keyId === keyIds.at(-1))!
    expect(last.envelope.members.map((one) => one.member).sort()).toEqual([uriOf('iryna'), uriOf('olena')])
    expect((await read(world, olena)).filter((text) => !text.startsWith('('))).toEqual(['двоє', 'троє', 'знову двоє'])
  })

  it('leaves without asking who is in the group: its server may be silent', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [, taras] = devices
    world.calls = []
    await taras.leave(chatOf(world, taras))
    expect(world.calls).toEqual(['departFromGroup'])
    expect(world.person(uriOf('taras'))).toBeUndefined()
  })

  it('makes a new key for someone who left and joined again', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [olena, taras] = devices
    await send(world, olena, 'раз')
    await taras.leave(chatOf(world, taras))
    await add(world, olena, taras)
    await send(world, olena, 'два')
    expect(await read(world, taras)).toEqual(['(joined)', 'два'])
  })

  it("sends nothing while a member's keys are not the ones known, until the person accepts them", async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [olena, taras] = devices
    await send(world, taras, 'старі ключі')
    // The owner starts over: they stay in the group, with other keys.
    const again = await world.join('olena')
    const refused = await send(world, taras, 'таємниця').catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(KeysChangedError)
    expect((refused as KeysChangedError).record).toMatchObject({ actor: olena.device.actor, keyVersion: 2 })
    expect(world.rows.filter((row) => row.ciphertext)).toHaveLength(1)

    await taras.accept(chatOf(world, taras), [(refused as KeysChangedError).record])
    await send(world, taras, 'таємниця')
    expect((await read(world, again)).at(-1)).toBe('таємниця')
  })

  it("does not show what came under keys it hasn't accepted as text", async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [, taras] = devices
    await send(world, taras, 'раз')
    const again = await world.join('olena')
    await send(world, again, 'від нових ключів')
    expect((await read(world, taras)).at(-1)).toBe('unverified')
    await taras.accept(chatOf(world, taras), (await taras.roster(world.chatId)).changed)
    expect((await read(world, taras)).at(-1)).toBe('від нових ключів')
  })

  it('sends nothing to someone the owner did not invite', async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna')
    const [, taras] = devices
    await world.join('mallory')
    const invites = [null, { ...world.person(uriOf('iryna'))!.invite!, member: uriOf('mallory') }]
    for (const invite of invites) {
      world.people = world.people.filter((one) => one.actor !== uriOf('mallory'))
      world.people.push({ actor: uriOf('mallory'), state: 'member', keyVersion: 1, invite, inviteProfile: null, from: 0 })
      world.roster++
      await expect(send(world, taras, 'таємниця')).rejects.toBeInstanceOf(ForgedRosterError)
      expect((await taras.roster(world.chatId)).forged.map((actor) => actor.username)).toEqual(['mallory'])
    }
    // Nor remembers them as someone known.
    expect(world.marks.has(`${uriOf('taras')}|${uriOf('mallory')}`)).toBe(false)
    expect(world.rows.some((row) => row.ciphertext)).toBe(false)
  })

  it('does not take back someone removed with the invitation they had', async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna')
    const [olena, taras, iryna] = devices
    await send(world, taras, 'троє')
    const before = world.person(iryna.device.actor)!
    await olena.remove(chatOf(world, olena), iryna.device.actor, 'member')
    await send(world, taras, 'без Ірини')
    world.people.push(before)
    world.roster++
    await expect(send(world, taras, 'таємниця')).rejects.toBeInstanceOf(ForgedRosterError)
    expect((await taras.roster(world.chatId)).forged.map((actor) => actor.username)).toEqual(['iryna'])
    // Invited again by the owner, they are in.
    world.drop(iryna.device.actor)
    await add(world, olena, iryna)
    await send(world, taras, 'знову троє')
    expect((await read(world, iryna)).at(-1)).toBe('знову троє')
  })

  it('makes another key and sends the same message once when the members changed meanwhile', async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna')
    const [olena, taras] = devices
    await send(world, olena, 'раз')
    world.beforeMessage = () => {
      world.beforeMessage = () => undefined
      world.drop(uriOf('iryna'))
    }
    const clientId = crypto.randomUUID()
    const { row } = await send(world, olena, 'два', clientId)
    expect(row.clientId).toBe(clientId)
    expect((await read(world, taras)).at(-1)).toBe('два')
    expect(world.keys.at(-1)!.envelope.members).toHaveLength(2)
  })

  it('stops after five tries when the members keep changing', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    let tries = 0
    world.beforeMessage = () => {
      tries++
      world.roster++
    }
    await expect(send(world, devices[0], 'раз')).rejects.toMatchObject({ code: 'GROUP_CHAT_STALE' })
    expect(tries).toBe(5)
  })

  it('sends nothing when a key names a later list of members than the server shows', async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna')
    const [olena, taras, iryna] = devices
    await send(world, olena, 'троє')
    const three = [...world.people]
    const { roster } = world
    world.drop(iryna.device.actor)
    await send(world, olena, 'двоє')
    await read(world, taras)
    // The server goes back to the old list: what it hides is that someone went.
    world.people = three
    world.roster = roster
    await expect(send(world, taras, 'таємниця')).rejects.toBeInstanceOf(ForgedRosterError)
  })

  it('gives a new device of a person everything since they joined, with nothing to accept', async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna')
    const [olena, taras, iryna] = devices
    await send(world, olena, 'раз')
    await iryna.leave(chatOf(world, iryna))
    await send(world, taras, 'два')
    await read(world, taras)
    const phone = world.again(taras)
    expect((await read(world, phone)).filter((text) => !text.startsWith('('))).toEqual(['раз', 'два'])
    await send(world, phone, 'з телефона')
    expect((await read(world, olena)).at(-1)).toBe('з телефона')
    expect((await phone.profile(chatOf(world, phone)))?.name).toBe('Плетиво')
  })

  it("shows nothing that its sender didn't sign, and nothing by a stranger", async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna')
    const [olena, taras] = devices
    await send(world, taras, 'від Тараса')
    const [row] = world.rows.slice(-1)
    row.senderUri = uriOf('iryna')
    expect((await read(world, olena)).at(-1)).toBe('unreadable')

    // A key made by someone who was never in the group, and their message under it.
    const mallory = await world.join('mallory')
    const { groupId, roster } = world
    const { envelope, wraps, chatKey } = await createGroupKey({
      groupId,
      creator: mallory.device.holder,
      roster,
      members: [mallory.device.record, olena.device.record],
    })
    const { keyId } = envelope
    world.keys.push({ envelope: groupKeyToJson(envelope), wraps: wraps.map(groupWrapToJson), roster, profile: null })
    const clientId = crypto.randomUUID()
    const payload = { v: 1, type: 'text', text: 'я теж тут', sentAt: new Date().toISOString(), attachments: [] } as const
    const ciphertext = await encryptGroupMessage({ groupId, chatKey, keyId, clientId, sender: mallory.device.holder, payload: { ...payload, attachments: [] } })
    world.rows.push({ ...row, senderUri: mallory.device.actor, clientId, keyId, ciphertext: toBase64Url(ciphertext) })
    expect((await read(world, olena)).at(-1)).toBe('unreadable')
  })

  it('shows the name to who is invited, and keeps it through every new key', async () => {
    const { world, devices } = await groupOf('olena')
    const [olena] = devices
    const taras = await world.join('taras')
    await olena.invite(chatOf(world, olena), summaryOf(uriOf('taras')))
    expect(await taras.profile(chatOf(world, taras))).toMatchObject(NAME)
    await taras.join(chatOf(world, taras))
    expect(await taras.profile(chatOf(world, taras))).toMatchObject(NAME)
    // Whoever makes the next key carries the name over, as the owner signed it.
    await send(world, taras, 'перше')
    await vi.waitFor(() => expect(chatOf(world, taras).profile).toEqual({ keyId: world.keys.at(-1)!.envelope.keyId, number: 1 }))
    await olena.rename(chatOf(world, olena), { name: 'Нова назва', avatar: null })
    expect((await taras.profile(chatOf(world, taras)))?.name).toBe('Нова назва')
    // Nobody but the owner can make one up.
    await expect(taras.rename(chatOf(world, taras), { name: 'Чужа', avatar: null })).rejects.toThrow()
  })

  it('gives the name of the last of two devices that rename from the same one', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [olena, taras] = devices
    const phone = world.again(olena)
    // Both have read the group as it is now.
    await send(world, olena, 'раз')
    await send(world, phone, 'два')
    await olena.rename(chatOf(world, olena), { name: 'З комп’ютера', avatar: null })
    await phone.rename(chatOf(world, phone), { name: 'З телефона', avatar: null })
    expect((await taras.profile(chatOf(world, taras)))?.name).toBe('З телефона')
    expect((await olena.profile(chatOf(world, olena)))?.name).toBe('З телефона')
  })

  it('keeps the newer name when an older answer comes after it', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [olena, taras] = devices
    await send(world, olena, 'раз')
    await vi.waitFor(() => expect(chatOf(world, taras).profile).not.toBeNull())
    const before = chatOf(world, taras)
    const server = taras['server']
    const old = await server.groupProfileOf(world.chatId)
    let answer!: (view: typeof old) => void
    vi.spyOn(server, 'groupProfileOf').mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    const late = taras.profile(before)
    await olena.rename(chatOf(world, olena), { name: 'Нова назва', avatar: null })
    expect((await taras.profile(chatOf(world, taras)))?.name).toBe('Нова назва')
    answer(old)
    expect((await late)?.name).toBe('Нова назва')
    expect((await taras.profile(chatOf(world, taras)))?.name).toBe('Нова назва')
  })

  it('takes nobody out who has joined since their invitation was to be taken back', async () => {
    const { world, devices } = await groupOf('olena')
    const [olena] = devices
    const taras = await world.join('taras')
    await olena.invite(chatOf(world, olena), summaryOf(uriOf('taras')))
    const server = olena['server']
    const depart = server.departFromGroup
    vi.spyOn(server, 'departFromGroup').mockImplementationOnce(async (...asked) => {
      await taras.join(chatOf(world, taras))
      return depart(...asked)
    })
    await expect(olena.remove(chatOf(world, olena), uriOf('taras'), 'invited')).rejects.toBeInstanceOf(MembershipChangedError)
    expect(world.person(uriOf('taras'))?.state).toBe('member')
    await olena.remove(chatOf(world, olena), uriOf('taras'), 'member')
    expect(world.person(uriOf('taras'))).toBeUndefined()
  })

  it('declines nothing once the person has joined on another device', async () => {
    const { world, devices } = await groupOf('olena')
    const taras = await world.join('taras')
    await devices[0].invite(chatOf(world, devices[0]), summaryOf(uriOf('taras')))
    const invitation = chatOf(world, taras)
    const phone = world.again(taras)
    await phone.join(chatOf(world, phone))
    await expect(taras.leave(invitation)).rejects.toBeInstanceOf(MembershipChangedError)
    expect(world.person(uriOf('taras'))?.state).toBe('member')
  })

  it('gives a key without a name the name, when a member opens the group', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [olena, taras] = devices
    await send(world, olena, 'раз')
    await vi.waitFor(() => expect(world.keys.at(-1)!.profile).not.toBeNull())
    await taras.profile(chatOf(world, taras))
    world.keys.at(-1)!.profile = null
    await taras.profile(chatOf(world, taras))
    await taras.carryName(chatOf(world, taras))
    expect(world.keys.at(-1)!.profile?.number).toBe(1)
  })

  it('invites no one whose keys changed before the person accepts them', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [olena, taras] = devices
    await taras.leave(chatOf(world, taras))
    await world.join('taras')
    await expect(olena.invite(chatOf(world, olena), summaryOf(uriOf('taras')))).rejects.toBeInstanceOf(KeysChangedError)
    expect(world.people).toHaveLength(1)
  })

  it('signs the invitations again after the owner starts over, so that who comes later can check them', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [, taras] = devices
    await send(world, taras, 'раз')
    const olena = await world.join('olena')
    const iryna = await world.join('iryna')
    // Their name for the group went with their old keys, until a member writes under the new ones.
    await olena.roster(world.chatId)
    await expect(olena.invite(chatOf(world, olena), summaryOf(uriOf('iryna')))).rejects.toMatchObject({ name: 'NoGroupNameError' })
    await olena.rename(chatOf(world, olena), { name: 'Плетиво 2', avatar: null })
    await add(world, olena, iryna)
    await send(world, iryna, 'від Ірини')
    expect((await read(world, olena)).at(-1)).toBe('від Ірини')
    expect((await iryna.profile(chatOf(world, iryna)))?.name).toBe('Плетиво 2')
  })

  it('tells a departure that was signed from one the server made up', async () => {
    const { world, devices } = await groupOf('olena', 'taras', 'iryna', 'danylo')
    const [olena, taras, iryna] = devices
    await taras.roster(world.chatId)
    await iryna.leave(chatOf(world, iryna))
    await olena.remove(chatOf(world, olena), uriOf('danylo'), 'member')
    const chat = chatOf(world, taras)
    const lines = () => world.rowsFor(taras.device.actor).slice(-2)
    for (const line of lines()) expect(await taras.proven(chat, line)).toBe(true)
    const [left, removed] = lines()
    expect(await taras.proven(chat, { ...left, event: { ...left.event!, proof: null } })).toBe(false)
    expect(await taras.proven(chat, { ...left, event: { ...left.event!, proof: removed.event!.proof } })).toBe(false)
  })

  it('believes no server that names another owner', async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [, taras] = devices
    const mallory = await world.join('mallory')
    // They made a group of their own under this one's id, with invitations they signed.
    world.owner = mallory.device.actor
    world.people.push({ actor: mallory.device.actor, state: 'member', keyVersion: 1, invite: null, inviteProfile: null, from: 0 })
    for (const one of world.members()) {
      if (one.actor === world.owner) continue
      const member = accountRecordFromJson(world.current(one.actor))
      one.invite = groupInviteToJson(signGroupInvite({ groupId: world.groupId, owner: mallory.device.holder, member, roster: world.roster }))
    }
    await expect(send(world, taras, 'таємниця')).rejects.toBeInstanceOf(ForgedRosterError)
  })

  it('joins only with an invitation the owner signed for these very keys', async () => {
    const { world, devices } = await groupOf('olena')
    const [olena] = devices
    const taras = await world.join('taras')
    const iryna = await world.join('iryna')
    await olena.invite(chatOf(world, olena), summaryOf(uriOf('taras')))
    await olena.invite(chatOf(world, olena), summaryOf(uriOf('iryna')))
    world.person(uriOf('taras'))!.invite = world.person(uriOf('iryna'))!.invite
    await expect(taras.join(chatOf(world, taras))).rejects.toBeInstanceOf(ForgedRosterError)
    await iryna.join(chatOf(world, iryna))
    expect(world.members()).toHaveLength(2)
  })

  it("says when this device's own keys were replaced", async () => {
    const { world, devices } = await groupOf('olena', 'taras')
    const [olena] = devices
    await world.join('olena')
    await expect(send(world, olena, 'раз')).rejects.toBeInstanceOf(OwnKeysReplacedError)
  })
})
