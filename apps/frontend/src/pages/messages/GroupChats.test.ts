import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import * as client from '../../lib/api'
import type { GroupDevice } from '../../lib/e2ee/groupDevice'
import { GroupWorld, summaryOf, uriOf } from '../../lib/e2ee/groupWorld'
import { unreadMessages } from '../../lib/messages/api'
import { emitMessageEvent } from '../../lib/messages/events'
import * as http from '../../lib/messages/groupApi'
import { refreshUnreadMessages } from '../../lib/messages/unread'
import { MyProfileContext, type MyProfile, type MyProfileStore } from '../../lib/myProfile'
import { GroupChats } from './GroupChats'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The screens with real devices and keys, over a server made for the test (lib/e2ee/groupWorld.ts).
const { shownDevice } = vi.hoisted(() => ({ shownDevice: { now: null as unknown } }))
vi.mock('../../lib/e2ee/groupDevice', async (original) => ({ ...(await original<object>()), groupDeviceOf: () => shownDevice.now }))
vi.mock('../../lib/messages/groupApi', async (original) => ({
  groupPath: (await original<typeof http>()).groupPath,
  listGroupChats: vi.fn(),
  unreactToGroupMessage: vi.fn(),
  groupMessageReactions: vi.fn(),
  deleteGroupMessage: vi.fn(),
  groupMessagesOf: vi.fn(),
  markGroupRead: vi.fn(async () => undefined),
  setGroupMuted: vi.fn(async () => undefined),
  deleteGroupChat: vi.fn(async () => undefined),
}))
vi.mock('../../lib/messages/api', async (original) => ({ ...(await original<object>()), unreadMessages: vi.fn(async () => ({ messages: 0, requests: 0 })) }))
vi.mock('../../lib/e2ee/account', () => ({ ownKeysReplaced: vi.fn() }))
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), api: vi.fn() }))

let world: GroupWorld
let olena: GroupDevice
let taras: GroupDevice
let host: HTMLDivElement
let root: Root
let path: string

const chatOf = (device: GroupDevice) => world.chatFor(device.device.actor)
const say = (device: GroupDevice, text: string) => device.send(chatOf(device), { text, files: [], attachmentIds: [], clientId: crypto.randomUUID() })
const thread = () => `/messages/${world.chatId}?list=groups`

function Screen({ device }: { device: GroupDevice }) {
  const { id } = useParams()
  const at = useLocation()
  useEffect(() => {
    path = at.pathname + at.search
  })
  return createElement(GroupChats, { device: device.device, id })
}

async function show(device: GroupDevice, at: string) {
  shownDevice.now = device
  const { actor } = device.device
  const { username, handle } = summaryOf(actor)
  vi.mocked(http.listGroupChats).mockImplementation(async () => ({ items: world.person(actor) ? [world.chatFor(actor)] : [] }))
  vi.mocked(http.groupMessagesOf).mockImplementation(async (_id, query) => world.page(actor, query))
  vi.mocked(http.deleteGroupMessage).mockImplementation(async (_id, messageId) => world.deleteMessage(actor, messageId))
  const store = { profile: { username, handle } as MyProfile, save: vi.fn() } as MyProfileStore
  await act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [at], key: actor + at },
        createElement(
          MyProfileContext,
          { value: store },
          createElement(Routes, null, createElement(Route, { path: '/messages/:id?', element: createElement(Screen, { device }) })),
        ),
      ),
    ),
  )
}

/** Waits until `check` holds. React shows what changed only as an `act` ends: many short ones. */
async function until(check: () => void) {
  for (const end = Date.now() + 2000; ; ) {
    await act(async () => new Promise((done) => setTimeout(done, 10)))
    try {
      return check()
    } catch (error) {
      if (Date.now() > end) throw error
    }
  }
}
const text = () => host.textContent!
const lines = () => [...host.querySelectorAll('ol > li')].map((li) => li.textContent!)
const button = (name: string, within: ParentNode = host) =>
  [...within.querySelectorAll<HTMLElement>('button, a')].find((one) => (one.getAttribute('aria-label') ?? one.textContent) === name)
const dialog = () => [...host.querySelectorAll('dialog')].find((one) => one.open)!
const press = async (name: string, within?: ParentNode) => {
  const target = button(name, within)
  if (!target) throw new Error(`No "${name}" among: ${[...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent).join(' | ')}`)
  await act(async () => target.click())
}
async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const field = () => host.querySelector<HTMLTextAreaElement>('textarea')!
const fromMenu = async (item: string) => {
  await press('Group menu')
  await press(item)
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  world = new GroupWorld()
  olena = await world.join('olena')
  taras = await world.join('taras')
  await olena.create({ name: 'Knitters', avatar: null })
  await olena.invite(chatOf(olena), summaryOf(uriOf('taras')))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the list of groups', () => {
  it('shows each by its name, with who wrote last and what', async () => {
    await taras.join(chatOf(taras))
    await say(olena, 'Hello **all**')
    await show(taras, '/messages?list=groups')
    await until(() => expect(text()).toContain('Knitters'))
    await until(() => expect(text()).toContain('olena: Hello all'))
    expect(text()).toContain('Choose a group')
  })

  it('shows an invitation with its name and who invites', async () => {
    await show(taras, '/messages?list=groups')
    await until(() => expect(text()).toContain('Knitters'))
    expect(text()).toContain('olena invites you')
  })

  it('counts invitations with what is unread, each in words', async () => {
    vi.mocked(unreadMessages).mockResolvedValueOnce({ messages: 2, requests: 0, groups: 2, invitations: 1 })
    await refreshUnreadMessages()
    await show(taras, '/messages?list=groups')
    const tab = () => [...host.querySelectorAll('[role="tab"]')].find((one) => one.textContent!.startsWith('Groups'))!
    await until(() => expect(tab().querySelector('[aria-hidden]')?.textContent).toBe('3'))
    expect(tab().textContent).toContain('2 unread, 1 invitation waits for an answer')
  })

  it('says what to do while there are none', async () => {
    await show(await world.join('iryna'), '/messages?list=groups')
    await until(() => expect(text()).toContain('Your group chats will be here'))
  })

  it('starts a new group at its name', async () => {
    await show(olena, '/messages?list=groups')
    await press('New group')
    expect(document.activeElement).toBe(dialog().querySelector('input:not([type="file"])'))
  })

  it('makes a group and opens it', async () => {
    world = new GroupWorld()
    await show(await world.join('iryna'), '/messages?list=groups')
    await press('New group')
    expect((button('Create', dialog()) as HTMLButtonElement).disabled).toBe(true)
    await type(dialog().querySelector<HTMLInputElement>('input:not([type="file"])')!, '  Family ')
    await press('Create', dialog())
    await until(() => expect(path).toBe(thread()))
    await until(() => expect(host.querySelector('header')!.textContent).toContain('Family'))
  })
})

describe('an invitation', () => {
  it('names the group and who invites, and opens the chat once the person joins', async () => {
    await say(olena, 'Before you')
    await show(taras, thread())
    await until(() => expect(button('Join')).toBeDefined())
    expect(text()).toContain('olena invites you to this group.')
    expect(field()).toBeNull()
    await press('Join')
    await until(() => expect(lines().join()).toContain('You joined'))
    expect(text()).not.toContain('Before you')
    expect(field().disabled).toBe(false)
  })

  it('from someone who is not a friend says so, keeps their picture back, and lets the person block them', async () => {
    const PICTURE = 'data:image/webp;base64,AAAA'
    world.friends = false
    world.people = world.people.filter((one) => one.state === 'member')
    await olena.rename(chatOf(olena), { name: 'Knitters', avatar: PICTURE })
    await olena.invite(chatOf(olena), summaryOf(uriOf('taras')))
    await show(taras, thread())
    await until(() => expect(text()).toContain("olena isn't among your friends"))
    expect(host.querySelector(`img[src="${PICTURE}"]`)).toBeNull()
    vi.mocked(client.api).mockResolvedValue(undefined)
    await press('Block olena')
    await until(() => expect(path).toBe('/messages?list=groups'))
    expect(client.api).toHaveBeenCalledWith(expect.stringMatching(/^\/blocks\/.*olena/), { method: 'PUT' })
    // Not declined: that would tell the owner something.
    expect(world.person(uriOf('taras'))).toBeDefined()

    await until(() => expect(text()).toContain('olena invites you'))
    expect(host.querySelector(`img[src="${PICTURE}"]`)).toBeNull()
  })

  it('from a friend shows its picture', async () => {
    const PICTURE = 'data:image/webp;base64,AAAA'
    world.people = world.people.filter((one) => one.state === 'member')
    await olena.rename(chatOf(olena), { name: 'Knitters', avatar: PICTURE })
    await olena.invite(chatOf(olena), summaryOf(uriOf('taras')))
    await show(taras, thread())
    await until(() => expect(host.querySelector(`img[src="${PICTURE}"]`)).not.toBeNull())
    expect(button('Block olena')).toBeUndefined()
  })

  it('lets the person accept the new keys of who invites, and join', async () => {
    await taras.device.lookup('@olena@a.example')
    world.people = world.people.filter((one) => one.state === 'member')
    const renewed = await world.join('olena')
    await renewed.rename(chatOf(renewed), { name: 'Knitters', avatar: null })
    await renewed.invite(chatOf(renewed), summaryOf(uriOf('taras')))
    await show(taras, thread())
    await until(() => expect(button('Join')).toBeDefined())
    await press('Join')
    await until(() => expect(text()).toContain("olena's keys changed"))
    expect(world.person(uriOf('taras'))!.state).toBe('invited')
    await press('Accept new keys')
    await until(() => expect(world.person(uriOf('taras'))!.state).toBe('member'))
    await until(() => expect(field()).not.toBeNull())
  })

  it('goes from the list and from what is unread once the person blocks who sent it', async () => {
    world.friends = false
    await show(taras, thread())
    await until(() => expect(button('Block olena')).toBeDefined())
    vi.mocked(client.api).mockResolvedValue(undefined)
    vi.mocked(http.listGroupChats).mockResolvedValue({ items: [] })
    vi.mocked(unreadMessages).mockClear()
    await press('Block olena')
    await until(() => expect(text()).toContain('Your group chats will be here'))
    expect(text()).not.toContain('olena invites you')
    expect(unreadMessages).toHaveBeenCalled()
  })

  it('goes from the screen when it is taken back', async () => {
    await show(taras, thread())
    await until(() => expect(button('Join')).toBeDefined())
    await olena.remove(chatOf(olena), uriOf('taras'), 'invited')
    await act(async () => emitMessageEvent({ event: 'group_chat', conversationId: world.chatId }))
    await until(() => expect(button('Join')).toBeUndefined())
    // Sent anew, it is there again.
    await olena.invite(chatOf(olena), summaryOf(uriOf('taras')))
    await act(async () => emitMessageEvent({ event: 'group_chat', conversationId: world.chatId }))
    await until(() => expect(button('Join')).toBeDefined())
  })

  it('opens the chat when the person joins on another device', async () => {
    await show(taras, thread())
    await until(() => expect(button('Join')).toBeDefined())
    const phone = world.again(taras)
    await phone.join(chatOf(phone))
    await act(async () => emitMessageEvent({ event: 'group_chat', conversationId: world.chatId }))
    await until(() => expect(field()).not.toBeNull())
  })

  it('says so when the group could not be read once joined, and tries again', async () => {
    await show(taras, thread())
    await until(() => expect(button('Join')).toBeDefined())
    const details = vi.spyOn(taras, 'details').mockRejectedValue(new client.ApiError(503, 'HTTP_ERROR', 'Down for a moment'))
    await press('Join')
    const section = () => host.querySelector('section[aria-label="Group Knitters"]')!
    await until(() => expect(button('Try again', section())).toBeDefined())
    expect(text()).not.toContain('Joining…')
    details.mockRestore()
    await press('Try again', section())
    await until(() => expect(lines().join()).toContain('You joined'))
  })

  it('is not declined once the person has joined on another device, and says so', async () => {
    await show(taras, thread())
    await until(() => expect(button('Decline')).toBeDefined())
    const phone = world.again(taras)
    await phone.join(chatOf(phone))
    await press('Decline')
    await until(() => expect(text()).toContain("You've already joined this group on another device"))
    expect(lines().join()).toContain('You joined')
    expect(world.person(uriOf('taras'))?.state).toBe('member')
  })

  it('goes back to the list when declined', async () => {
    await show(taras, thread())
    await until(() => expect(button('Decline')).toBeDefined())
    await press('Decline')
    await until(() => expect(path).toBe('/messages?list=groups'))
    expect(world.person(uriOf('taras'))).toBeUndefined()
  })
})

describe('a group chat', () => {
  beforeEach(async () => {
    await taras.join(chatOf(taras))
  })

  it('names who wrote, once for messages in a row, and not the person themselves', async () => {
    for (const said of ['One', 'Two']) await say(olena, said)
    await say(taras, 'Three')
    await show(taras, thread())
    await until(() => expect(lines()).toHaveLength(5))
    const names = [...host.querySelectorAll('ol a')].map((a) => a.textContent)
    expect(names).toEqual(['olena'])
    // Said to a screen reader with each.
    expect(lines().filter((line) => line.includes('olena'))).toHaveLength(2)
    expect(host.querySelector('header')!.textContent).toContain('2 members')
  })

  it('sends what the person writes, and takes files and stickers too', async () => {
    await show(taras, thread())
    await until(() => expect(field()).not.toBeNull())
    expect(button('Attach files')).toBeDefined()
    await type(field(), 'Hi there')
    await press('Send')
    await until(() => expect(world.rows.at(-1)!.ciphertext).not.toBeNull())
    await until(() => expect(lines().at(-1)).toContain('Hi there'))
    expect(field().value).toBe('')
  })

  const menuItems = (within: ParentNode) => [...within.querySelectorAll('[role="menuitem"]')].map((one) => one.getAttribute('aria-label') ?? one.textContent)
  /** The last message's bubble. */
  const last = () => [...host.querySelectorAll('ol > li')].at(-1)!

  it('deletes the person’s own message for everyone, and offers it for nobody else’s', async () => {
    await say(olena, 'Theirs')
    await say(taras, 'Mine')
    await show(taras, thread())
    await until(() => expect(lines().at(-1)).toContain('Mine'))
    const theirs = [...host.querySelectorAll('ol > li')].at(-2)!
    await press('Message actions', theirs)
    expect(menuItems(theirs)).toEqual(['More emoji', 'Copy'])
    await press('Message actions', last())
    expect(menuItems(last())).toEqual(['More emoji', 'Copy', 'Delete'])
    await press('Delete', last().querySelector('[role="menu"]')!)
    expect(dialog().textContent).toContain('It will be deleted for everyone in the group.')
    await press('Delete', dialog())
    await until(() => expect(lines().at(-1)).toContain('Message deleted'))
    expect(world.rows.at(-1)!.ciphertext).toBeNull()
  })

  it('reacts from a message’s menu, and shows who did', async () => {
    await say(olena, 'At seven?')
    await olena.react(chatOf(olena), world.rowsFor(uriOf('olena')).at(-1)!, '👍')
    await show(taras, thread())
    await until(() => expect(button('👍, 1 person', last())).toBeDefined())
    await press('👍, 1 person', last())
    await until(() => expect(button('👍, 2 people', last())).toBeDefined())
    await until(() => expect(world.rows.at(-1)!.reactions).toHaveLength(2))
    await press('Message actions', last())
    await press('Who reacted')
    const people = [...dialog().querySelectorAll('li')].map((li) => `${li.querySelector('b')!.textContent} ${li.lastElementChild!.textContent}`)
    expect(people).toEqual(['olena 👍', 'taras (You) 👍'])
  })

  it('tells who came, went and was removed, and only by their own word', async () => {
    const [iryna, bohdan, marta] = [await world.join('iryna'), await world.join('bohdan'), await world.join('marta')]
    for (const one of [iryna, bohdan, marta]) {
      await olena.invite(chatOf(olena), summaryOf(one.device.actor))
      await one.join(chatOf(one))
    }
    // This person's device met them while they were in: it knows their signatures.
    await taras.roster(world.chatId)
    await iryna.leave(chatOf(iryna))
    await olena.remove(chatOf(olena), uriOf('bohdan'), 'member')
    // The server takes someone out by itself, and says that they left.
    world.drop(uriOf('marta'))
    world.line('left', uriOf('marta'))
    await show(taras, thread())
    await until(() => expect(lines().at(-1)).toBe('marta is no longer in the group'))
    expect(lines().slice(-6)).toEqual(['iryna joined', 'bohdan joined', 'marta joined', 'iryna left', 'olena removed bohdan', 'marta is no longer in the group'])
  })

  it('warns of changed keys, and takes no message until they are accepted', async () => {
    await taras.roster(world.chatId)
    await world.join('olena')
    await show(taras, thread())
    await until(() => expect(text()).toContain("olena's keys changed"))
    expect(field().disabled).toBe(true)
    await press('Accept new keys')
    await until(() => expect(field().disabled).toBe(false))
    expect(text()).not.toContain('keys changed')
  })

  it('accepts only the keys it shows, and takes no message while others of the owner vouch for people', async () => {
    await taras.roster(world.chatId)
    await (await world.join('olena')).roster(world.chatId)
    // Not online since: the invitations are still signed with the second keys.
    await world.join('olena')
    await show(taras, thread())
    await until(() => expect(text()).toContain("olena's keys changed"))
    await press('Accept new keys')
    await until(() => expect(text()).toContain('Other keys of olena'))
    expect((world.marks.get(`${uriOf('taras')}|${uriOf('olena')}`) ?? []).map((mark) => mark.keyVersion).sort()).toEqual([1, 3])
    expect(field().disabled).toBe(true)
    // Their device has no code for keys it no longer has.
    expect(button('Compare safety codes')).toBeUndefined()
    await press('Accept these keys')
    await until(() => expect(field().disabled).toBe(false))
  })

  it('asks about older keys of the same person apart from the new ones, and takes messages without that', async () => {
    await taras.roster(world.chatId)
    const second = await world.join('olena')
    await say(second, 'Under the second')
    await (await world.join('olena')).roster(world.chatId)
    await show(taras, thread())
    await until(() => expect(text()).toContain("olena's keys changed"))
    expect(text()).not.toContain('Other keys of olena')
    await press('Accept new keys')
    await until(() => expect(text()).toContain('Other keys of olena'))
    expect(field().disabled).toBe(false)
    const accepted = () => (world.marks.get(`${uriOf('taras')}|${uriOf('olena')}`) ?? []).map((mark) => mark.keyVersion).sort()
    expect(accepted()).toEqual([1, 3])
    expect(text()).not.toContain('Under the second')
    await press('Accept these keys')
    await until(() => expect(text()).toContain('Under the second'))
    expect(accepted()).toEqual([1, 2, 3])
    expect(text()).not.toContain('Other keys of olena')
  })

  it('names whom the owner did not let in, and sends nothing', async () => {
    await world.join('mallory')
    world.people.push({ actor: uriOf('mallory'), state: 'member', keyVersion: 1, invite: null, inviteProfile: null, from: 0 })
    world.roster++
    await show(taras, thread())
    await until(() => expect(text()).toContain("doesn't check out"))
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('mallory')
    expect(field().disabled).toBe(true)
  })

  it('lets a member leave, once they confirm', async () => {
    await show(taras, thread())
    await until(() => expect(button('Group menu')).toBeDefined())
    await press('Group menu')
    for (const ownerOnly of ['Delete group', 'Invite people', 'Name and picture']) expect(button(ownerOnly)).toBeUndefined()
    await press('Leave group')
    expect(world.person(uriOf('taras'))).toBeDefined()
    await press('Leave group', dialog())
    await until(() => expect(path).toBe('/messages?list=groups'))
    expect(world.person(uriOf('taras'))).toBeUndefined()
  })

  it('turns notifications off and on', async () => {
    await show(taras, thread())
    await until(() => expect(button('Group menu')).toBeDefined())
    await fromMenu('Turn off notifications')
    expect(http.setGroupMuted).toHaveBeenCalledWith(world.chatId, true)
    await until(() => expect(host.querySelector('header [role="img"]')?.getAttribute('aria-label')).toBe('Notifications are off'))
    await press('Group menu')
    expect(button('Turn on notifications')).toBeDefined()
  })

  it('says so when the group is gone, with a way back', async () => {
    await show(taras, thread())
    await until(() => expect(field()).not.toBeNull())
    await olena.remove(chatOf(olena), uriOf('taras'), 'member')
    await act(async () => emitMessageEvent({ event: 'group_chat', conversationId: world.chatId }))
    await until(() => expect(text()).toContain('This group is no longer here'))
    expect(button('Back to groups')).toBeDefined()
    expect(field()).toBeNull()
  })

  describe('for its owner', () => {
    beforeEach(async () => {
      await show(olena, thread())
      await until(() => expect(button('Group menu')).toBeDefined())
    })

    it('offers friends of this server who are not in it yet', async () => {
      await world.join('iryna')
      const friend = (name: string, handle = `@${name}@a.example`) => ({ actor: { ...summaryOf(uriOf(name)), handle } })
      vi.mocked(client.api).mockResolvedValue({ items: [friend('taras'), friend('iryna'), friend('bob', '@bob@b.example')], nextCursor: null })
      await fromMenu('Invite people')
      await until(() => expect(button('Invite iryna', dialog())).toBeDefined())
      expect(button('Invite bob', dialog())).toBeUndefined()
      expect(button('Invite taras', dialog())).toBeUndefined()
      await press('Invite iryna', dialog())
      await until(() => expect(world.person(uriOf('iryna'))?.state).toBe('invited'))
      await until(() => expect(dialog().textContent).toContain('Invited'))
    })

    it('finds anyone on this server by name, friends first', async () => {
      await world.join('irena')
      const found = (name: string, change: object = {}) => ({ actor: summaryOf(uriOf(name)), friendship: 'none', local: true, self: false, ...change })
      vi.mocked(client.api).mockImplementation(async (asked) => {
        if (!asked.startsWith('/search/people?q=ir')) return { items: [{ actor: summaryOf(uriOf('iryna')) }], nextCursor: null }
        const people = [found('irena'), found('iryna', { friendship: 'friends' }), found('irbob', { local: false }), found('irolena', { self: true }), found('taras')]
        return { items: people, nextCursor: null }
      })
      await fromMenu('Invite people')
      await until(() => expect(button('Invite iryna', dialog())).toBeDefined())
      expect(button('Invite irena', dialog())).toBeUndefined()
      await type(dialog().querySelector('input')!, 'ir')
      await until(() => expect(button('Invite irena', dialog())).toBeDefined())
      const offered = [...dialog().querySelectorAll('li button')].map((one) => one.getAttribute('aria-label'))
      expect(offered).toEqual(['Invite iryna', 'Invite irena'])
      await press('Invite irena', dialog())
      await until(() => expect(world.person(uriOf('irena'))?.state).toBe('invited'))
    })

    it('starts an invitation at the search field', async () => {
      await fromMenu('Invite people')
      expect(document.activeElement).toBe(dialog().querySelector('input'))
    })

    it('says that people of other servers cannot be invited yet', async () => {
      vi.mocked(client.api).mockResolvedValue({ items: [], nextCursor: null })
      await fromMenu('Invite people')
      await type(dialog().querySelector('input')!, '@bob@b.example')
      await until(() => expect(dialog().textContent).toContain('b.example is another server'))
    })

    it('says why someone could not be invited', async () => {
      vi.mocked(client.api).mockResolvedValue({ items: [{ actor: summaryOf(uriOf('iryna')) }], nextCursor: null })
      vi.spyOn(olena, 'invite').mockRejectedValue(new client.ApiError(404, 'E2EE_NOT_AVAILABLE', 'none'))
      await fromMenu('Invite people')
      await until(() => expect(button('Invite iryna', dialog())).toBeDefined())
      await press('Invite iryna', dialog())
      await until(() => expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("iryna: This person hasn't turned messages on yet."))
    })

    it('invites a friend whose keys changed, once the person accepts them', async () => {
      await world.join('iryna')
      await olena.device.lookup('@iryna@a.example')
      await world.join('iryna')
      vi.mocked(client.api).mockResolvedValue({ items: [{ actor: summaryOf(uriOf('iryna')) }], nextCursor: null })
      await fromMenu('Invite people')
      await until(() => expect(button('Invite iryna', dialog())).toBeDefined())
      await press('Invite iryna', dialog())
      await until(() => expect(dialog().textContent).toContain("iryna's keys changed"))
      expect(world.person(uriOf('iryna'))).toBeUndefined()
      await press('Accept new keys', dialog())
      await until(() => expect(world.person(uriOf('iryna'))?.state).toBe('invited'))
      await until(() => expect(dialog().textContent).toContain('Invited'))
      expect(dialog().textContent).not.toContain('keys changed')
    })

    it('opens its members from its name and their count, one button', async () => {
      const who = () => host.querySelector<HTMLElement>('header button[aria-haspopup="dialog"]')!
      await until(() => expect(who().textContent).toMatch(/Knitters.*member/))
      await act(async () => who().click())
      expect(dialog().textContent).toContain('Owner')
      // A list is read from its title, not from the first person's button.
      expect(document.activeElement!.textContent).toBe('Members')
    })

    it('removes a member, once confirmed', async () => {
      await fromMenu('Members')
      expect(dialog().textContent).toContain('Owner')
      await press('Actions: taras', dialog())
      await press('Remove from the group', dialog())
      expect(world.person(uriOf('taras'))).toBeDefined()
      await press('Remove')
      await until(() => expect(world.person(uriOf('taras'))).toBeUndefined())
      await until(() => expect(button('Actions: taras')).toBeUndefined())
    })

    it('takes no invitation back from someone who joined meanwhile, and says so', async () => {
      const iryna = await world.join('iryna')
      await olena.invite(chatOf(olena), summaryOf(uriOf('iryna')))
      await act(async () => emitMessageEvent({ event: 'group_chat', conversationId: world.chatId }))
      await fromMenu('Members')
      await until(() => expect(button('Actions: iryna')).toBeDefined())
      await iryna.join(chatOf(iryna))
      await press('Actions: iryna', dialog())
      await press('Take the invitation back', dialog())
      await until(() => expect(dialog().textContent).toContain('They have joined in the meantime'))
      expect(world.person(uriOf('iryna'))?.state).toBe('member')
      await press('Actions: iryna', dialog())
      expect(button('Remove from the group', dialog())).toBeDefined()
    })

    it('renames it', async () => {
      await until(() => expect(host.querySelector('header')!.textContent).toContain('Knitters'))
      await fromMenu('Name and picture')
      const input = dialog().querySelector<HTMLInputElement>('input:not([type="file"])')!
      expect(input.value).toBe('Knitters')
      await type(input, 'Weavers')
      await press('Save', dialog())
      await until(() => expect(host.querySelector('header')!.textContent).toContain('Weavers'))
      expect(dialog()).toBeUndefined()
    })

    it('deletes it for everyone, once confirmed', async () => {
      await fromMenu('Delete group')
      expect(http.deleteGroupChat).not.toHaveBeenCalled()
      await press('Delete group', dialog())
      expect(http.deleteGroupChat).toHaveBeenCalledWith(world.chatId)
      await until(() => expect(path).toBe('/messages?list=groups'))
    })
  })
})
