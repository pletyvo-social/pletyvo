import { MyProfileContext, type MyProfile } from '@pletyvo/core/myProfile'
import type { FriendView, Page } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { FriendsPage } from './FriendsPage'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Pending = { path: string; resolve: (body: unknown) => void; reject: (error: unknown) => void }

/** Requests the page made, answered when a test says so. */
const pending: Pending[] = []

vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: vi.fn((path: string) =>
    // The counts are an extra the list doesn't wait for: they never come.
    path === '/friends/summary'
      ? new Promise(() => {})
      : new Promise((resolve, reject) => pending.push({ path, resolve, reject })),
  ),
}))

/** The dialog is tested on its own: here it only says that someone was added. */
let addedInDialog: () => void
vi.mock('../components/AddFriendDialog', () => ({
  AddFriendDialog: ({ onChanged }: { onChanged: () => void }) => {
    addedInDialog = onChanged
    return null
  },
}))

const FRIENDS = '/friends?limit=50'
const INCOMING = '/friends/requests?direction=incoming&limit=50'

const me = { username: 'serhii', handle: '@serhii@pletyvo.test', displayName: 'Сергій' } as MyProfile

const olena: FriendView = {
  actor: {
    id: 'id-olena',
    type: 'person',
    username: 'olena',
    handle: '@olena@pletyvo.test',
    displayName: 'Olena',
    verified: false,
    url: 'https://pletyvo.test/users/olena',
    avatar: null,
    persona: null,
  },
  friendship: 'incoming',
  since: '2026-12-01T10:00:00.000Z',
  mutualFriends: 0,
  message: 'Hi, it is Olena from the book club',
}

/** Someone else asking, with no note. */
const asking = (username: string, displayName: string): FriendView => ({
  ...olena,
  actor: {
    ...olena.actor,
    id: `id-${username}`,
    username,
    handle: `@${username}@pletyvo.test`,
    displayName,
    url: `https://pletyvo.test/users/${username}`,
  },
  message: null,
})

const page = (items: FriendView[]): Page<FriendView> => ({ items, nextCursor: null })

/** Takes the oldest request that `matches`. */
function take(matches: (path: string) => boolean) {
  const index = pending.findIndex((request) => matches(request.path))
  expect(index).toBeGreaterThan(-1)
  return pending.splice(index, 1)[0]
}

/** Answers the oldest request for exactly `path`. */
async function answer(path: string | ((path: string) => boolean), body: unknown) {
  const request = take(typeof path === 'string' ? (p) => p === path : path)
  await act(async () => request.resolve(body))
}

/** Fails the oldest request for exactly `path`. */
async function fail(path: string) {
  const request = take((p) => p === path)
  await act(async () => request.reject(new Error('offline')))
}

const asked = (path: string) => pending.filter((request) => request.path === path).length

describe('FriendsPage', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    pending.length = 0
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(MyProfileContext.Provider, { value: { profile: me, save: async () => {} } }, createElement(FriendsPage)),
        ),
      )
    })
    await answer(FRIENDS, page([]))
  })

  afterEach(() => {
    act(() => root.unmount())
    document.body.replaceChildren()
  })

  const text = () => host.textContent ?? ''
  const click = (button: HTMLButtonElement) => act(async () => button.click())
  const tab = (label: string) => click([...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === label)!)
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)

  /** Olena's request on screen from an earlier load, with a fresh load of it still under way. */
  async function requestsLoadingAgain(first = page([olena])) {
    await tab('Requests')
    await answer(INCOMING, first)
    await tab('Sent')
    await tab('Requests')
    expect(asked(INCOMING)).toBe(1)
    expect(button('Accept')).toBeDefined()
  }

  it("offers a banned person's request only to turn it down", async () => {
    await tab('Requests')
    await answer(INCOMING, page([{ ...olena, actor: { ...olena.actor, banned: true } }]))

    expect(text()).toContain('Banned User')
    expect(button('Accept')).toBeUndefined()
    expect(button('Decline')).toBeDefined()
  })

  it('keeps an accept made while the list loads again, even if that answer predates it', async () => {
    await requestsLoadingAgain()
    await click(button('Accept')!)
    await answer((p) => p.endsWith('/accept'), { ...olena, friendship: 'friends' })
    expect(text()).toContain("You're friends now")
    // The load under way, and a read after the accept.
    expect(asked(INCOMING)).toBe(2)

    // The load begun before the accept lands first: Olena is not asking again.
    await answer(INCOMING, page([olena]))
    expect(text()).toContain("You're friends now")
    expect(button('Accept')).toBeUndefined()
    expect(text()).not.toContain(olena.message)

    await answer(INCOMING, page([]))
    expect(text()).toContain('No new requests')
  })

  it('keeps the read after an accept when it lands before the load begun earlier', async () => {
    await requestsLoadingAgain()
    await click(button('Accept')!)
    await answer((p) => p.endsWith('/accept'), { ...olena, friendship: 'friends' })
    const [earlier, after] = [take((p) => p === INCOMING), take((p) => p === INCOMING)]
    await act(async () => after.resolve(page([])))
    expect(text()).toContain('No new requests')
    await act(async () => earlier.resolve(page([olena])))
    expect(text()).toContain('No new requests')
    expect(button('Accept')).toBeUndefined()
  })

  it('keeps the accept when the read after it fails, and a later load still shows', async () => {
    await requestsLoadingAgain()
    await click(button('Accept')!)
    await answer((p) => p.endsWith('/accept'), { ...olena, friendship: 'friends' })
    await answer(INCOMING, page([olena]))
    await fail(INCOMING)
    expect(text()).toContain("You're friends now")
    expect(button('Accept')).toBeUndefined()

    // Leaving the tab and coming back reads it afresh, and that answer is shown.
    await tab('Sent')
    await tab('Requests')
    await answer(INCOMING, page([]))
    expect(text()).toContain('No new requests')
  })

  it('still shows more after an accept made while the list loads again, when the read after it fails', async () => {
    const first = { items: [olena, asking('bohdan', 'Bohdan')], nextCursor: 'next' }
    await requestsLoadingAgain(first)
    await click(button('Accept')!)
    await answer((p) => p.endsWith('/accept'), { ...olena, friendship: 'friends' })
    await answer(INCOMING, first)
    await fail(INCOMING)
    expect(text()).toContain("You're friends now")

    // The next page fails, and can be asked for again.
    await click(button('Show more')!)
    await fail(`${INCOMING}&cursor=next`)
    expect(button('Try again')?.disabled).toBe(false)

    await click(button('Try again')!)
    await answer(`${INCOMING}&cursor=next`, page([asking('taras', 'Taras')]))
    expect(text()).toContain('Taras')
    expect(text()).toContain("You're friends now")
    expect(button('Show more')).toBeUndefined()
  })

  it('keeps a declined request out while the list loads again', async () => {
    await requestsLoadingAgain()
    await click(button('Decline')!)
    await answer((p) => p.includes('direction=incoming') && !p.includes('limit='), undefined)
    expect(text()).not.toContain('Olena')

    await answer(INCOMING, page([olena]))
    expect(text()).not.toContain('Olena')
    expect(text()).toContain('No new requests')

    await answer(INCOMING, page([]))
    expect(text()).toContain('No new requests')
  })

  const declined = (path: string) => path.startsWith('/friends/requests/') && path.endsWith('?direction=incoming')
  const comeBack = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')))

  it('says why the list failed, and reads it again when asked to', async () => {
    await tab('Requests')
    await fail(INCOMING)
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    await click(button('Try again')!)
    await answer(INCOMING, page([olena]))
    expect(text()).toContain('Olena')
  })

  it('reads the list again when the app comes back, and keeps the rows until then or if that fails', async () => {
    await tab('Requests')
    await comeBack()
    // Still loading: that answer is on its way.
    expect(asked(INCOMING)).toBe(1)
    await answer(INCOMING, page([olena]))

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await comeBack()
    visibility.mockRestore()
    expect(asked(INCOMING)).toBe(0)

    await comeBack()
    expect(asked(INCOMING)).toBe(1)
    expect(text()).toContain('Olena')
    await fail(INCOMING)
    expect(text()).toContain('Olena')

    await comeBack()
    await answer(INCOMING, page([asking('bohdan', 'Bohdan'), olena]))
    expect(text()).toContain('Bohdan')
  })

  it('reads again after a change saved while the list was read again', async () => {
    const bohdan = asking('bohdan', 'Bohdan')
    await tab('Requests')
    await answer(INCOMING, page([olena, bohdan]))
    await comeBack()
    await click(button('Decline')!)
    await answer(declined, undefined)
    // Begun before the change, and after it.
    expect(asked(INCOMING)).toBe(2)
    await answer(INCOMING, page([olena, bohdan]))
    expect(text()).not.toContain('Olena')
    await answer(INCOMING, page([bohdan]))
    expect(text()).toContain('Bohdan')
    expect(text()).not.toContain('Olena')
  })

  it.each(['was read', 'still loads'])('reads the friends again when one was accepted meanwhile and the list %s', async (how) => {
    await tab('Requests')
    await answer(INCOMING, page([olena]))
    await click(button('Accept')!)
    await tab('Friends')
    if (how === 'was read') await answer(FRIENDS, page([]))
    await answer((p) => p.endsWith('/accept'), { ...olena, friendship: 'friends' })
    if (how === 'still loads') await answer(FRIENDS, page([]))
    await answer(FRIENDS, page([{ ...olena, friendship: 'friends', message: null }]))
    expect(text()).toContain('Olena')
    expect(asked(FRIENDS)).toBe(0)
  })

  it('shows the next people when the last one shown goes', async () => {
    await tab('Requests')
    await answer(INCOMING, { items: [olena], nextCursor: 'next' })
    await click(button('Decline')!)
    await answer(declined, undefined)
    expect(asked(INCOMING)).toBe(0)
    expect(text()).not.toContain('No new requests')
    await answer(`${INCOMING}&cursor=next`, page([asking('bohdan', 'Bohdan')]))
    expect(text()).toContain('Bohdan')
  })

  it('drops a next page asked for before the list was read again and ends elsewhere', async () => {
    await tab('Requests')
    await answer(INCOMING, { items: [olena], nextCursor: 'after-olena' })
    await click(button('Show more')!)
    expect(button('Show more')?.disabled).toBe(true)
    await comeBack()
    await answer(INCOMING, { items: [asking('bohdan', 'Bohdan')], nextCursor: 'after-bohdan' })
    await answer(`${INCOMING}&cursor=after-olena`, page([asking('taras', 'Taras')]))
    expect(text()).not.toContain('Taras')
    expect(button('Show more')?.disabled).toBe(false)
  })

  it('starts over when the dialog changed who is on the lists', async () => {
    await tab('Requests')
    await answer(INCOMING, page([olena]))
    act(() => addedInDialog())
    expect(text()).not.toContain('Olena')
    await answer(INCOMING, page([]))
    expect(text()).toContain('No new requests')
  })

  it('reads nothing again after an accept with no load under way', async () => {
    await tab('Requests')
    await answer(INCOMING, page([olena]))
    await click(button('Accept')!)
    await answer((p) => p.endsWith('/accept'), { ...olena, friendship: 'friends' })
    expect(text()).toContain("You're friends now")
    expect(asked(INCOMING)).toBe(0)
  })

  /** Bob, on another server. */
  const bob: FriendView = {
    ...olena,
    actor: {
      ...olena.actor,
      id: 'id-bob',
      username: 'bob',
      handle: '@bob@b.localhost:3102',
      displayName: 'Bob',
      url: 'http://b.localhost:3102/users/bob',
    },
    message: null,
  }
  const nameLink = (name: string) => [...host.querySelectorAll('a')].find((a) => a.textContent === name)!

  it('opens a friend on another server in the app by their address, and one here by their username', async () => {
    await tab('Requests')
    await answer(INCOMING, page([]))
    await tab('Friends')
    await answer(FRIENDS, page([{ ...bob, friendship: 'friends' }, { ...olena, friendship: 'friends', message: null }]))

    expect(nameLink('Bob').getAttribute('href')).toBe('/u/@bob@b.localhost:3102')
    expect(nameLink('Bob').target).toBe('')
    expect(nameLink('Olena').getAttribute('href')).toBe('/u/olena')
    expect(nameLink('Olena').target).toBe('')
  })

  it('opens someone asking from another server in the app too', async () => {
    await tab('Requests')
    await answer(INCOMING, page([bob]))
    expect(nameLink('Bob').getAttribute('href')).toBe('/u/@bob@b.localhost:3102')
    expect(nameLink('Bob').target).toBe('')
  })
})
