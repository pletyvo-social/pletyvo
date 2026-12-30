import * as client from '@pletyvo/api-client/api'
import type { GroupDevice } from '@pletyvo/core/e2ee/groupDevice'
import { GroupWorld, summaryOf, uriOf } from '@pletyvo/core/e2ee/groupWorld'
import { unreadMessages } from '@pletyvo/core/messages/api'
import { emitMessageEvent } from '@pletyvo/core/messages/events'
import * as http from '@pletyvo/core/messages/groupApi'
import { refreshUnreadMessages } from '@pletyvo/core/messages/unread'
import { MyProfileContext, type MyProfile, type MyProfileStore } from '@pletyvo/core/myProfile'
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { GroupChats } from './GroupChats'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The screens with real devices and keys, over a server made for the test (@pletyvo/core/e2ee/groupWorld).
const { shownDevice } = vi.hoisted(() => ({ shownDevice: { now: null as unknown } }))
vi.mock('@pletyvo/core/e2ee/groupDevice', async (original) => ({ ...(await original<object>()), groupDeviceOf: () => shownDevice.now }))
vi.mock('@pletyvo/core/messages/groupApi', async (original) => ({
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
vi.mock('@pletyvo/core/messages/api', async (original) => ({ ...(await original<object>()), unreadMessages: vi.fn(async () => ({ messages: 0, requests: 0 })) }))
vi.mock('@pletyvo/core/e2ee/account', () => ({ ownKeysReplaced: vi.fn() }))
vi.mock('@pletyvo/api-client/api', async (original) => ({ ...(await original<object>()), api: vi.fn() }))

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

  it('says of a message under changed keys that it is not checked yet, as the chat does', async () => {
    await taras.join(chatOf(taras))
    await world.join('iryna')
    await taras.device.lookup('@iryna@a.example')
    // She started over before the owner, who never met her, invited her.
    const again = await world.join('iryna')
    await olena.invite(chatOf(olena), summaryOf(uriOf('iryna')))
    await again.join(chatOf(again))
    await say(again, 'New phone')
    await show(taras, '/messages?list=groups')
    await until(() => expect(text()).toContain("iryna: Can't be checked yet"))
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
    expect(button('Attach photos, videos or files')).toBeDefined()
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

    it('offers friends who are not in it yet, of other servers too', async () => {
      await world.join('iryna')
      const friend = (name: string) => ({ actor: summaryOf(uriOf(name)) })
      vi.mocked(client.api).mockResolvedValue({ items: [friend('taras'), friend('iryna'), friend('bob@b.example')], nextCursor: null })
      await fromMenu('Invite people')
      await until(() => expect(button('Invite iryna', dialog())).toBeDefined())
      expect(button('Invite bob', dialog())!.closest('li')!.textContent).toContain('@bob@b.example')
      expect(button('Invite taras', dialog())).toBeUndefined()
      await press('Invite iryna', dialog())
      await until(() => expect(world.person(uriOf('iryna'))?.state).toBe('invited'))
      await until(() => expect(dialog().textContent).toContain('Invited'))
    })

    it('finds anyone known here by name, friends first', async () => {
      await world.join('irena')
      const found = (name: string, change: object = {}) => ({ actor: summaryOf(uriOf(name)), friendship: 'none', local: true, self: false, ...change })
      vi.mocked(client.api).mockImplementation(async (asked) => {
        if (!asked.startsWith('/search/people?q=ir')) return { items: [{ actor: summaryOf(uriOf('iryna')) }], nextCursor: null }
        const people = [found('irena'), found('iryna', { friendship: 'friends' }), found('irbob@b.example', { local: false }), found('irolena', { self: true }), found('taras')]
        return { items: people, nextCursor: null }
      })
      await fromMenu('Invite people')
      await until(() => expect(button('Invite iryna', dialog())).toBeDefined())
      expect(button('Invite irena', dialog())).toBeUndefined()
      await type(dialog().querySelector('input')!, 'ir')
      await until(() => expect(button('Invite irena', dialog())).toBeDefined())
      const offered = [...dialog().querySelectorAll('li button')].map((one) => one.getAttribute('aria-label'))
      expect(offered).toEqual(['Invite iryna', 'Invite irena', 'Invite irbob'])
      await press('Invite irena', dialog())
      await until(() => expect(world.person(uriOf('irena'))?.state).toBe('invited'))
    })

    const offered = () => [...dialog().querySelectorAll('li button')].map((one) => one.getAttribute('aria-label'))
    const [friends, ir, iro] = ['/friends?limit=50', '/search/people?q=ir&limit=50', '/search/people?q=iro&limit=50']
    /** The server answers when the test says so: `asks` waits until a path is asked for, `finds` answers it with one person. */
    function answering() {
      const waiting = new Map<string, (page: unknown) => void>()
      vi.mocked(client.api).mockImplementation((asked) => new Promise((done) => waiting.set(asked, done)))
      const asks = (path: string) => until(() => expect([...waiting.keys()]).toContain(path))
      const finds = (path: string, name: string) =>
        act(async () => waiting.get(path)!({ items: [{ actor: summaryOf(uriOf(name)), friendship: 'none', local: true, self: false }], nextCursor: null }))
      return { asks, finds }
    }

    it('offers no friends who come once a name is typed', async () => {
      const { asks, finds } = answering()
      await fromMenu('Invite people')
      await asks(friends)
      await type(dialog().querySelector('input')!, 'ir')
      await finds(friends, 'iryna')
      expect(offered()).toEqual([])
      await asks(ir)
      await finds(ir, 'irena')
      expect(offered()).toEqual(['Invite irena'])
    })

    it('keeps who was found while another name is looked up, and drops an answer that comes late', async () => {
      const { asks, finds } = answering()
      await fromMenu('Invite people')
      await asks(friends)
      await finds(friends, 'iryna')
      await type(dialog().querySelector('input')!, 'ir')
      await asks(ir)
      expect(offered()).toEqual(['Invite iryna'])
      await type(dialog().querySelector('input')!, 'iro')
      await asks(iro)
      await finds(iro, 'irodion')
      await finds(ir, 'irena')
      expect(offered()).toEqual(['Invite irodion'])
    })

    it('reads friends page by page until there is someone to choose from', async () => {
      const friend = (name: string) => ({ actor: summaryOf(uriOf(name)) })
      vi.mocked(client.api).mockImplementation(async (asked) =>
        // A page of people who are in the group is nobody to choose from.
        asked.includes('cursor=') ? { items: [friend('iryna')], nextCursor: null } : { items: Array(50).fill(friend('taras')), nextCursor: 'c1' },
      )
      await fromMenu('Invite people')
      await until(() => expect(button('Invite iryna', dialog())).toBeDefined())
      expect(vi.mocked(client.api).mock.calls.map(([asked]) => asked)).toEqual(['/friends?limit=50', '/friends?limit=50&cursor=c1'])
    })

    it('starts an invitation at the search field', async () => {
      await fromMenu('Invite people')
      expect(document.activeElement).toBe(dialog().querySelector('input'))
    })

    it('says who can be invited, and how to write an address, at the search field', async () => {
      vi.mocked(client.api).mockResolvedValue({ items: [], nextCursor: null })
      await fromMenu('Invite people')
      const hint = document.getElementById(dialog().querySelector('input')!.getAttribute('aria-describedby') ?? '')
      expect(hint?.textContent).toContain('@name@server')
    })

    describe('by an address on another server', () => {
      const bob = { actor: summaryOf(uriOf('bob@b.example')), friendship: 'none', local: false, self: false }
      const answers = (address: () => Promise<unknown>) =>
        vi.mocked(client.api).mockImplementation(async (asked) => (asked.startsWith('/search/address') ? address() : { items: [], nextCursor: null }))
      const look = async () => {
        await fromMenu('Invite people')
        await type(dialog().querySelector('input')!, '@bob@b.example')
      }

      it('finds and invites them', async () => {
        await world.join('bob@b.example')
        let found: (one: unknown) => void = () => undefined
        answers(() => new Promise((done) => (found = done)))
        await look()
        await until(() => expect(dialog().querySelector('[role="status"]')?.textContent).toBe('Looking on b.example…'))
        await until(() => expect(client.api).toHaveBeenCalledWith('/search/address?address=%40bob%40b.example'))
        found(bob)
        await until(() => expect(button('Invite bob', dialog())).toBeDefined())
        expect(dialog().textContent).toContain('@bob@b.example')
        await press('Invite bob', dialog())
        await until(() => expect(world.person(uriOf('bob@b.example'))?.state).toBe('invited'))
      })

      it('says that nobody has that name there, until another address is typed', async () => {
        answers(() => Promise.reject(new client.ApiError(404, 'ACTOR_NOT_FOUND', 'none')))
        await look()
        await until(() => expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('b.example has nobody called @bob. Check the name.'))
        await type(dialog().querySelector('input')!, '@bob@b.example.org')
        expect(dialog().querySelector('[role="alert"]')).toBeNull()
        expect(dialog().querySelector('[role="status"]')?.textContent).toBe('Looking on b.example.org…')
        // Typed again, it is known; it is asked again all the same.
        const before = vi.mocked(client.api).mock.calls.length
        await type(dialog().querySelector('input')!, '@bob@b.example')
        expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('b.example has nobody called @bob. Check the name.')
        await until(() => expect(vi.mocked(client.api).mock.calls.slice(before)).toEqual([['/search/address?address=%40bob%40b.example']]))
      })

      it('offers nobody found before while it looks', async () => {
        vi.mocked(client.api).mockImplementation((asked) =>
          asked.startsWith('/search/address') ? new Promise(() => {}) : Promise.resolve({ items: [{ actor: summaryOf(uriOf('iryna')) }], nextCursor: null }),
        )
        await fromMenu('Invite people')
        await until(() => expect(button('Invite iryna', dialog())).toBeDefined())
        await type(dialog().querySelector('input')!, '@bob@b.example')
        expect(button('Invite iryna', dialog())).toBeUndefined()
        expect(dialog().querySelector('[role="status"]')?.textContent).toBe('Looking on b.example…')
      })

      it('says that the server is silent, and asks it again', async () => {
        answers(() => Promise.reject(new client.ApiError(502, 'SERVER_UNREACHABLE', 'silent')))
        await look()
        await until(() => expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("b.example isn't answering"))
        let found: ((one: unknown) => void) | undefined
        answers(() => new Promise((done) => (found = done)))
        await press('Try again', dialog())
        expect(dialog().querySelector('[role="alert"]')).toBeNull()
        expect(dialog().querySelector('[role="status"]')?.textContent).toBe('Looking on b.example…')
        await until(() => expect(found).toBeDefined())
        found!(bob)
        await until(() => expect(button('Invite bob', dialog())).toBeDefined())
        expect(dialog().querySelector('[role="alert"]')).toBeNull()
      })

      it('forgets who was not found as soon as someone is', async () => {
        vi.mocked(client.api).mockImplementation(async (asked) => {
          if (asked.includes('nobody')) throw new client.ApiError(404, 'ACTOR_NOT_FOUND', 'none')
          return asked.startsWith('/search/address') ? bob : { items: [], nextCursor: null }
        })
        await fromMenu('Invite people')
        const input = dialog().querySelector('input')!
        await type(input, '@nobody@b.example')
        await until(() => expect(dialog().querySelector('[role="alert"]')).not.toBeNull())
        await type(input, '@bob@b.example')
        await until(() => expect(button('Invite bob', dialog())).toBeDefined())
        await type(input, '@nobody@b.example')
        expect(dialog().querySelector('[role="alert"]')).toBeNull()
        expect(dialog().querySelector('[role="status"]')?.textContent).toBe('Looking on b.example…')
      })

      it('says that someone found there is in the group already', async () => {
        answers(() => Promise.resolve({ ...bob, actor: summaryOf(uriOf('taras')) }))
        await look()
        await until(() => expect(dialog().textContent).toContain('This person is already in the group or invited.'))
        expect(button('Invite taras', dialog())).toBeUndefined()
      })

      it('says why their server cannot take part', async () => {
        answers(() => Promise.resolve(bob))
        vi.spyOn(olena, 'invite').mockRejectedValue(new client.ApiError(404, 'E2EE_NOT_AVAILABLE', 'none'))
        await look()
        await until(() => expect(button('Invite bob', dialog())).toBeDefined())
        await press('Invite bob', dialog())
        await until(() =>
          expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("bob: This person hasn't turned messages on yet, or their server doesn't support them."),
        )
      })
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

describe('a group of another server', () => {
  const silent = () => new client.ApiError(502, 'REMOTE_SERVER_UNREACHABLE', "a.example isn't answering, and this group is kept there.")
  let bob: GroupDevice

  beforeEach(async () => {
    bob = await world.join('bob@b.example')
    await olena.invite(chatOf(olena), summaryOf(uriOf('bob@b.example')))
  })

  it('says before joining which server will see what', async () => {
    await show(bob, thread())
    await until(() => expect(text()).toContain('olena invites you to this group.'))
    expect(text()).toContain('The group is kept on a.example.')
    await show(taras, thread())
    await until(() => expect(text()).toContain('olena invites you to this group.'))
    expect(text()).not.toContain('is kept on')
  })

  it('shows the pictures of stickers from the servers of who sent them', async () => {
    await taras.join(chatOf(taras))
    await bob.join(chatOf(bob))
    const sticker = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', caption: 'Hi' }
    const stick = (device: GroupDevice) => device.send(chatOf(device), { sticker, text: '', files: [], attachmentIds: [], clientId: crypto.randomUUID() })
    await stick(taras)
    await stick(bob)
    await show(bob, thread())
    const path = `/api/v1/stickers/${sticker.id}/image`
    await until(() => expect([...host.querySelectorAll('img[alt="Hi"]')].map((img) => img.getAttribute('src'))).toEqual([`https://a.example${path}`, path]))
    // Who writes from another server is named with that server.
    const theirs = lines().find((line) => line.includes('taras') && line.includes('a.example'))
    expect(theirs).toBeDefined()
    expect(theirs).not.toContain('@taras')
  })

  it('keeps what was read when its server falls silent, and says so above it', async () => {
    await bob.join(chatOf(bob))
    await say(olena, 'Before')
    await show(bob, thread())
    await until(() => expect(text()).toContain('Before'))
    const details = vi.spyOn(bob, 'details').mockRejectedValue(silent())
    await act(async () => emitMessageEvent({ event: 'group_chat', conversationId: world.chatId }))
    await until(() => expect(host.querySelector('section [role="alert"]')?.textContent).toContain("a.example isn't answering"))
    expect(text()).toContain('Before')
    details.mockRestore()
    await press('Try again', host.querySelector('section[aria-label="Group Knitters"]')!)
    await until(() => expect(host.querySelector('section [role="alert"]')).toBeNull())
  })

  it('names its server when that is silent, under the name of the group, and tries again', async () => {
    await bob.join(chatOf(bob))
    const details = vi.spyOn(bob, 'details').mockRejectedValue(silent())
    await show(bob, thread())
    await until(() => expect(host.querySelector('section [role="alert"]')?.textContent).toContain("a.example isn't answering"))
    const section = host.querySelector('section[aria-label="Group Knitters"]')!
    expect(button('Back to groups', section)).toBeDefined()
    details.mockRestore()
    await press('Try again', section)
    await until(() => expect(field()).not.toBeNull())
  })

  describe('whose server never answers', () => {
    const section = () => host.querySelector('section[aria-label="Group Knitters"]')!
    const isIn = () => world.person(uriOf('bob@b.example')) !== undefined

    it('can be left, once confirmed', async () => {
      await bob.join(chatOf(bob))
      vi.spyOn(bob, 'details').mockRejectedValue(silent())
      await show(bob, thread())
      await until(() => expect(button('Leave group', section())).toBeDefined())
      await press('Leave group', section())
      expect(isIn()).toBe(true)
      await press('Leave group', dialog())
      await until(() => expect(path).toBe('/messages?list=groups'))
      expect(isIn()).toBe(false)
    })

    it('can have its invitation declined', async () => {
      vi.spyOn(bob, 'details').mockRejectedValue(silent())
      await show(bob, thread())
      await until(() => expect(button('Decline', section())).toBeDefined())
      expect(button('Leave group', section())).toBeUndefined()
      await press('Decline', section())
      await until(() => expect(isIn()).toBe(false))
    })
  })

  it('shows the addresses of its people, the role of the owner beside', async () => {
    await bob.join(chatOf(bob))
    await show(bob, thread())
    await until(() => expect(button('Group menu')).toBeDefined())
    await fromMenu('Members')
    const people = [...dialog().querySelectorAll('li')].map((li) => li.textContent)
    expect(people[0]).toContain('@olena@a.example')
    expect(people[0]).toContain('Owner')
    expect(people.at(-1)).toContain('@bob@b.example')
  })
})
