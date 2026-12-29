import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api'
import type { GroupDevice } from '../e2ee/groupDevice'
import { GroupWorld, summaryOf, uriOf } from '../e2ee/groupWorld'
import { setShownConversation } from './chatThread'
import { emitMessageEvent } from './events'
import * as http from './groupApi'
import { type GroupThread, groupThreadOf } from './groupThread'
import { previewsNow } from './previews'

vi.mock('./groupApi', () => ({ groupMessagesOf: vi.fn(), markGroupRead: vi.fn(async () => undefined), setGroupMuted: vi.fn(async () => undefined) }))
vi.mock('./api', () => ({ unreadMessages: vi.fn(async () => ({ messages: 0, requests: 0 })) }))
vi.mock('../e2ee/account', () => ({ ownKeysReplaced: vi.fn() }))

const NAME = { name: 'Плетиво', avatar: null }
let world: GroupWorld
let olena: GroupDevice
let taras: GroupDevice
let thread: GroupThread

const chatOf = (device: GroupDevice) => world.chatFor(device.device.actor)
const say = (device: GroupDevice, text: string) => device.send(chatOf(device), { text, clientId: crypto.randomUUID() })
const changed = () => emitMessageEvent({ event: 'group_chat', conversationId: world.chatId })
const came = () => emitMessageEvent({ event: 'message', conversationId: world.chatId, messageId: world.rows.at(-1)!.id })

/** What is on screen: texts, `(kind)` for a line, `…state` for one on its way. */
const shown = () =>
  thread.snapshot().messages.map((one) => {
    if (one.kind === 'outgoing') return `…${one.outgoing.state}`
    if (one.row.event) return `(${one.row.event.kind})`
    return one.readout.status === 'ok' && one.readout.payload.type === 'text' ? one.readout.payload.text : one.readout.status
  })

async function invite(device: GroupDevice) {
  await olena.invite(chatOf(olena), summaryOf(device.device.actor))
}

beforeEach(async () => {
  world = new GroupWorld()
  olena = await world.join('olena')
  taras = await world.join('taras')
  await olena.create(NAME)
  await invite(taras)
  await taras.join(chatOf(taras))
  vi.mocked(http.groupMessagesOf).mockImplementation(async (_id, query) => world.page(uriOf('taras'), query))
  vi.mocked(http.markGroupRead).mockClear()
  thread = groupThreadOf(world.chatId, taras)
  setShownConversation(world.chatId)
})

describe('GroupThread', () => {
  it('opens with the name, the people, and messages with lines about the group among them', async () => {
    await say(olena, 'Привіт')
    const iryna = await world.join('iryna')
    await invite(iryna)
    await iryna.join(chatOf(iryna))
    await say(iryna, 'І я тут')
    await thread.open()
    expect(shown()).toEqual(['(joined)', 'Привіт', '(joined)', 'І я тут'])
    await vi.waitFor(() => expect(thread.snapshot().profile).toEqual(NAME))
    expect(thread.snapshot().members.map((member) => member.actor.username)).toEqual(['olena', 'taras', 'iryna'])
    expect(thread.snapshot().people.get(uriOf('iryna'))?.username).toBe('iryna')
    expect(previewsNow().get(world.chatId)).toMatchObject({ readout: { status: 'ok' }, group: { sender: { username: 'iryna' }, event: null } })
  })

  it('shows an invitation with its name and no messages, until the person joins', async () => {
    const iryna = await world.join('iryna')
    await invite(iryna)
    vi.mocked(http.groupMessagesOf).mockImplementation(async (_id, query) => world.page(uriOf('iryna'), query))
    thread = groupThreadOf(world.chatId, iryna)
    await thread.open()
    expect(thread.snapshot()).toMatchObject({ status: 'ready', messages: [], conversation: { state: 'invited' } })
    await vi.waitFor(() => expect(thread.snapshot().profile).toEqual(NAME))
    await thread.join()
    expect(thread.snapshot().conversation?.state).toBe('member')
    expect(shown()).toEqual(['(joined)'])
  })

  it('sends a message, and keeps a refused one for a retry', async () => {
    await thread.open()
    world.beforeMessage = () => {
      throw new ApiError(503, 'HTTP_ERROR', 'down')
    }
    thread.send('Привіт', [])
    expect(shown().at(-1)).toBe('…sending')
    await vi.waitFor(() => expect(shown().at(-1)).toBe('…failed'))
    world.beforeMessage = () => undefined
    const last = thread.snapshot().messages.at(-1)
    thread.retry(last?.kind === 'outgoing' ? last.outgoing.clientId : '')
    await vi.waitFor(() => expect(shown()).toEqual(['(joined)', 'Привіт']))
  })

  it('follows what others write and who comes', async () => {
    await thread.open()
    await say(olena, 'Привіт')
    came()
    await vi.waitFor(() => expect(shown()).toEqual(['(joined)', 'Привіт']))
    const iryna = await world.join('iryna')
    await invite(iryna)
    changed()
    await vi.waitFor(() => expect(thread.snapshot().members).toHaveLength(3))
    await iryna.join(chatOf(iryna))
    changed()
    await vi.waitFor(() => expect(shown()).toEqual(['(joined)', 'Привіт', '(joined)']))
  })

  it('reads the group once more when it changes while it is being read', async () => {
    const reading = thread.open()
    await olena.rename(chatOf(olena), { name: 'Нова назва', avatar: null })
    changed()
    changed()
    await reading
    await vi.waitFor(() => expect(thread.snapshot().profile?.name).toBe('Нова назва'))
    expect(shown()).toEqual(['(joined)', '(renamed)'])
  })

  it('warns when the keys of someone changed, and sends what waited once the person accepts them', async () => {
    await thread.open()
    await world.join('olena')
    changed()
    await vi.waitFor(() => expect(thread.snapshot().changed).toMatchObject([{ actor: uriOf('olena'), keyVersion: 2 }]))
    thread.send('Таємниця', [])
    await vi.waitFor(() => expect(shown().at(-1)).toBe('…failed'))
    await thread.acceptChangedKeys(thread.snapshot().changed)
    await vi.waitFor(() => expect(shown().at(-1)).toBe('Таємниця'))
    expect(thread.snapshot().changed).toEqual([])
  })

  it('names whom the owner did not sign in', async () => {
    await world.join('mallory')
    world.people.push({ actor: uriOf('mallory'), state: 'member', keyVersion: 1, invite: null, inviteProfile: null, from: 0 })
    world.roster++
    await thread.open()
    expect(thread.snapshot().forged.map((actor) => actor.username)).toEqual(['mallory'])
  })

  it('shows nothing of a group the person was taken out of', async () => {
    await say(olena, 'Привіт')
    await thread.open()
    await olena.remove(chatOf(olena), uriOf('taras'))
    changed()
    await vi.waitFor(() => expect(thread.snapshot().status).toBe('failed'))
    expect(thread.snapshot()).toMatchObject({ messages: [], conversation: null, error: { code: 'GROUP_CHAT_UNAVAILABLE' } })
  })

  it('marks read up to the newest, and mutes', async () => {
    await say(olena, 'Привіт')
    await thread.open()
    await thread.markRead()
    expect(http.markGroupRead).toHaveBeenCalledWith(world.chatId, world.rows.at(-1)!.id)
    await thread.mute(true)
    expect(http.setGroupMuted).toHaveBeenCalledWith(world.chatId, true)
    expect(thread.snapshot().conversation?.muted).toBe(true)
  })
})
