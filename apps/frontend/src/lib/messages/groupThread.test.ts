import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api'
import type { GroupDevice } from '../e2ee/groupDevice'
import { GroupWorld, summaryOf, uriOf } from '../e2ee/groupWorld'
import { setShownConversation, useThread } from './chatThread'
import { emitMessageEvent } from './events'
import { sealAndUpload } from './files'
import * as http from './groupApi'
import { type GroupThread, groupThreadOf } from './groupThread'
import { previewsNow } from './previews'

vi.mock('./groupApi', async (original) => ({
  groupPath: (await original<typeof import('./groupApi')>()).groupPath,
  groupMessagesOf: vi.fn(),
  markGroupRead: vi.fn(async () => undefined),
  setGroupMuted: vi.fn(async () => undefined),
  unreactToGroupMessage: vi.fn(),
  groupMessageReactions: vi.fn(),
  deleteGroupMessage: vi.fn(),
  deleteGroupChat: vi.fn(async () => undefined),
}))
vi.mock('./files', async (original) => ({ ...(await original<typeof import('./files')>()), sealAndUpload: vi.fn(), makePreview: vi.fn(async () => null) }))
vi.mock('./api', () => ({ unreadMessages: vi.fn(async () => ({ messages: 0, requests: 0 })) }))
vi.mock('../e2ee/account', () => ({ ownKeysReplaced: vi.fn() }))

const NAME = { name: 'Плетиво', avatar: null }
let world: GroupWorld
let olena: GroupDevice
let taras: GroupDevice
let thread: GroupThread

const chatOf = (device: GroupDevice) => world.chatFor(device.device.actor)
const say = (device: GroupDevice, text: string) => device.send(chatOf(device), { text, files: [], attachmentIds: [], clientId: crypto.randomUUID() })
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
  vi.mocked(http.unreactToGroupMessage).mockImplementation(async (_id, messageId) => world.unreact(uriOf('taras'), messageId))
  vi.mocked(http.groupMessageReactions).mockImplementation(async (_id, messageId) => world.reactionsTo(uriOf('taras'), messageId))
  vi.mocked(http.deleteGroupMessage).mockImplementation(async (_id, messageId) => world.deleteMessage(uriOf('taras'), messageId))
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

  /** The reactions to the newest message, as shown. */
  const reactions = () => {
    const last = thread.snapshot().messages.at(-1)
    return last?.kind === 'row' ? last.reactions.map((one) => `${one.actorUri?.split('/').at(-1)} ${one.emoji}`) : []
  }

  it('reacts, shows who else does, and takes it back', async () => {
    await say(olena, 'Зустріч о 19:00?')
    await thread.open()
    const { id } = world.rows.at(-1)!
    const giving = thread.react(id, '👍')
    // Shown at once, before the server has it.
    expect(reactions()).toEqual(['taras 👍'])
    await giving
    await olena.react(chatOf(olena), world.rowsFor(uriOf('olena')).at(-1)!, '🎉')
    emitMessageEvent({ event: 'message_reaction', conversationId: world.chatId, messageId: id })
    await vi.waitFor(() => expect(reactions()).toEqual(['taras 👍', 'olena 🎉']))
    await thread.react(id, '👍')
    expect(reactions()).toEqual(['olena 🎉'])
  })

  it('shows a reaction that waited for changed keys to be accepted', async () => {
    const before = await world.join('iryna')
    await invite(before)
    await before.join(chatOf(before))
    await thread.open()
    const iryna = await world.join('iryna')
    await olena.accept(chatOf(olena), [iryna.device.record])
    await invite(iryna)
    await iryna.join(chatOf(iryna))
    await say(olena, 'З поверненням')
    await iryna.react(chatOf(iryna), world.rowsFor(uriOf('iryna')).at(-1)!, '👋')
    await thread.open()
    expect(reactions()).toEqual([])
    await thread.acceptChangedKeys(thread.snapshot().changed)
    expect(reactions()).toEqual(['iryna 👋'])
  })

  it('knows who reacted after they left', async () => {
    const iryna = await world.join('iryna')
    await invite(iryna)
    await iryna.join(chatOf(iryna))
    await say(olena, 'Бувай')
    await iryna.react(chatOf(iryna), world.rowsFor(uriOf('iryna')).at(-1)!, '👋')
    await iryna.leave(chatOf(iryna))
    await thread.open()
    expect(thread.snapshot().people.get(uriOf('iryna'))?.username).toBe('iryna')
  })

  it('deletes a message of its own, and follows when others do', async () => {
    await say(olena, 'Чуже')
    await thread.open()
    thread.send('Зайве', [])
    await vi.waitFor(() => expect(shown()).toEqual(['(joined)', 'Чуже', 'Зайве']))
    await thread.remove(world.rows.at(-1)!.id)
    expect(shown()).toEqual(['(joined)', 'Чуже', 'deleted'])
    const theirs = world.rows.at(-2)!.id
    world.deleteMessage(uriOf('olena'), theirs)
    emitMessageEvent({ event: 'message_deleted', conversationId: world.chatId, messageId: theirs })
    expect(shown()).toEqual(['(joined)', 'deleted', 'deleted'])
  })

  it('uploads files to the group, and names them in the message', async () => {
    const id = 'a0000000-0000-7000-8000-000000000001'
    const ref = { id, key: 'A'.repeat(43), name: 'кіт.jpg', type: 'image/jpeg', size: 3 }
    vi.mocked(sealAndUpload).mockResolvedValue({ id, ref })
    await thread.open()
    thread.send('Ось', [new File(['abc'], 'кіт.jpg', { type: 'image/jpeg' })])
    await vi.waitFor(() => expect(shown()).toEqual(['(joined)', 'Ось']))
    expect(vi.mocked(sealAndUpload).mock.calls[0][0]).toBe(`/group-chats/${world.chatId}`)
    expect(world.rows.at(-1)!.attachments).toHaveLength(1)
    const last = thread.snapshot().messages.at(-1)
    expect(last).toMatchObject({ readout: { payload: { attachments: [ref] } } })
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

  it('reads a group that changes only while something shows it: an invitation is not the chat on screen', async () => {
    setShownConversation(null)
    const details = vi.spyOn(taras, 'details')
    changed()
    expect(details).not.toHaveBeenCalled()

    const root = createRoot(document.createElement('div'))
    const View = () => String(useThread(thread, false).members.length)
    await act(async () => root.render(createElement(View)))
    await vi.waitFor(() => expect(thread.snapshot().status).toBe('ready'))
    details.mockClear()
    await act(async () => changed())
    expect(details).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(thread.snapshot().refreshing).toBe(false))

    act(() => root.unmount())
    details.mockClear()
    changed()
    expect(details).not.toHaveBeenCalled()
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

  it('asks about each of someone’s changed keys on its own, and sends once those of now are accepted', async () => {
    const texts = () => shown().filter((one) => !one.startsWith('('))
    const second = await world.join('olena')
    await say(second, 'Під другими')
    await (await world.join('olena')).roster(world.chatId)
    await thread.open()
    expect(thread.snapshot()).toMatchObject({ changed: [{ keyVersion: 3 }], otherKeys: [{ keyVersion: 2 }] })
    await thread.acceptChangedKeys(thread.snapshot().changed)
    expect(thread.snapshot()).toMatchObject({ changed: [], otherKeys: [{ keyVersion: 2 }] })
    expect(texts()).toEqual(['unverified'])
    thread.send('Нове', [])
    await vi.waitFor(() => expect(texts()).toEqual(['unverified', 'Нове']))
    await thread.acceptChangedKeys(thread.snapshot().otherKeys)
    expect(thread.snapshot().otherKeys).toEqual([])
    expect(texts()).toEqual(['Під другими', 'Нове'])
  })

  it('names whom the owner did not sign in', async () => {
    await world.join('mallory')
    world.people.push({ actor: uriOf('mallory'), state: 'member', keyVersion: 1, invite: null, inviteProfile: null, from: 0 })
    world.roster++
    await thread.open()
    expect(thread.snapshot().forged.map((actor) => actor.username)).toEqual(['mallory'])
  })

  describe('when a refresh fails late', () => {
    const down = () => new ApiError(502, 'GROUP_SERVER_UNREACHABLE', 'down')
    let fail: (error: Error) => void
    let late: Promise<void>
    beforeEach(async () => {
      await thread.open()
      vi.mocked(http.groupMessagesOf).mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
      late = thread.loadNewer()
    })

    it('shows no error once a later refresh has worked', async () => {
      await thread.loadNewer()
      fail(down())
      await late
      expect(thread.snapshot().error).toBeNull()
    })

    it('shows no error once the thread was read again', async () => {
      await thread.open()
      fail(down())
      await late
      expect(thread.snapshot().error).toBeNull()
    })

    it('shows the error when nothing has worked since', async () => {
      fail(down())
      await late
      expect(thread.snapshot().error).toMatchObject({ code: 'GROUP_SERVER_UNREACHABLE' })
    })
  })

  it('shows nothing of a group the person was taken out of', async () => {
    await say(olena, 'Привіт')
    await thread.open()
    await olena.remove(chatOf(olena), uriOf('taras'), 'member')
    changed()
    await vi.waitFor(() => expect(thread.snapshot().status).toBe('failed'))
    expect(thread.snapshot()).toMatchObject({ messages: [], conversation: null, error: { code: 'GROUP_CHAT_UNAVAILABLE' } })
  })

  it('shows nothing from before once the person left and joined again', async () => {
    await say(olena, 'Давнє')
    await thread.open()
    await thread.leave()
    expect(shown()).toEqual([])
    expect(previewsNow().has(world.chatId)).toBe(false)
    await say(olena, 'Без Тараса')
    await invite(taras)
    await thread.open()
    await thread.join()
    expect(shown()).toEqual(['(joined)'])
  })

  it('shows nothing from before once the person left and joined again on another device', async () => {
    await say(olena, 'Давнє')
    await thread.open()
    const phone = world.again(taras)
    await phone.leave(chatOf(phone))
    await invite(taras)
    await phone.join(chatOf(phone))
    await say(olena, 'Нове')
    await thread.open()
    expect(shown()).toEqual(['(joined)', 'Нове'])
  })

  it('reads older messages of someone who is out since, under a key it has already', async () => {
    const iryna = await world.join('iryna')
    await invite(iryna)
    await iryna.join(chatOf(iryna))
    // The key is of someone who stays.
    await say(olena, 'Привіт')
    await say(iryna, 'Від Ірини')
    for (let i = 0; i < 31; i++) await say(olena, `${i}`)
    await olena.remove(chatOf(olena), uriOf('iryna'), 'member')
    await thread.open()
    expect(shown()).toHaveLength(30)
    await thread.loadOlder()
    expect(shown()).toContain('Від Ірини')
  })

  describe('with a message that was refused', () => {
    beforeEach(async () => {
      await thread.open()
      world.beforeMessage = () => {
        throw new ApiError(503, 'HTTP_ERROR', 'down')
      }
      thread.send('Привіт', [])
      await vi.waitFor(() => expect(shown().at(-1)).toBe('…failed'))
      expect(thread.hasUndelivered()).toBe(true)
    })

    it('lets it go once the person is taken out', async () => {
      await olena.remove(chatOf(olena), uriOf('taras'), 'member')
      changed()
      await vi.waitFor(() => expect(thread.snapshot().status).toBe('failed'))
      expect(thread.hasUndelivered()).toBe(false)
      expect(shown()).toEqual([])
    })

    it('lets it go once the person leaves', async () => {
      await thread.leave()
      expect(thread.hasUndelivered()).toBe(false)
    })

    it('lets it go once the group is deleted', async () => {
      await thread.deleteAll()
      expect(thread.hasUndelivered()).toBe(false)
    })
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
