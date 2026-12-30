import { ApiError } from '@pletyvo/api-client/api'
import { askFriend, lookupFriend } from '@pletyvo/core/friends'
import type { FriendLookup, FriendView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { AddFriendDialog } from './AddFriendDialog'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@pletyvo/core/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pletyvo/core/friends')>()),
  lookupFriend: vi.fn(),
  askFriend: vi.fn(),
  refreshFriendSummary: vi.fn(() => Promise.resolve()),
}))

const olena: FriendLookup = {
  actor: {
    id: 'https://example.org/users/olena',
    type: 'person',
    username: 'olena',
    handle: '@olena@example.org',
    displayName: 'Olena',
    verified: false,
    url: 'https://example.org/@olena',
    avatar: null,
    persona: null,
  },
  friendship: 'none',
  since: null,
  mutualFriends: 0,
  message: null,
  summary: null,
}

/** Types into a field the way the browser does, so React sees the change. */
function type(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('AddFriendDialog', () => {
  let host: HTMLDivElement
  let root: Root
  /** Answers the request being sent. */
  let answer: { resolve: (view: FriendView) => void; reject: (error: unknown) => void }

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.mocked(lookupFriend).mockResolvedValue(olena)
    vi.mocked(askFriend).mockImplementation(() => new Promise((resolve, reject) => (answer = { resolve, reject })))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() =>
      root.render(
        createElement(AddFriendDialog, {
          open: true,
          ownHandle: '@me@example.org',
          onClose: () => {},
          onChanged: () => {},
        }),
      ),
    )
    type(host.querySelector('input')!, 'olena@example.org')
    await act(() => vi.advanceTimersByTimeAsync(400))
  })

  afterEach(() => {
    act(() => root.unmount())
    document.body.replaceChildren()
    vi.useRealTimers()
    vi.resetAllMocks()
  })

  const text = () => host.textContent ?? ''
  const note = () => host.querySelector('textarea')
  const retryButton = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again')
  const send = () => act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())

  it('keeps the note as sent while the request is on its way', async () => {
    type(note()!, 'Hi, it is Olena from the choir')
    expect(note()!.readOnly).toBe(false)
    send()
    expect(askFriend).toHaveBeenCalledWith('@olena@example.org', 'Hi, it is Olena from the choir')
    expect(note()!.readOnly).toBe(true)
    await act(async () => answer.resolve({ ...olena, friendship: 'requested', since: '2026-12-12T00:00:00Z' }))
    expect(note()).toBeNull()
    // Olena is on this server: nothing to say about where it went.
    expect(text()).not.toContain('went to')
  })

  it('lets the note be edited again when sending fails', async () => {
    type(note()!, 'Hi')
    send()
    await act(async () => answer.reject(new Error('offline')))
    expect(note()!.readOnly).toBe(false)
    expect(note()!.value).toBe('Hi')
  })

  /** Bob, on another server. */
  const bob: FriendLookup = {
    ...olena,
    actor: {
      ...olena.actor,
      id: 'http://b.localhost:3102/users/bob',
      username: 'bob',
      handle: '@bob@b.localhost:3102',
      displayName: 'Bob',
      url: 'http://b.localhost:3102/users/bob',
    },
  }

  /** Looks up `address` instead, answered with `found`. */
  async function lookUp(address: string, found: FriendLookup | Error) {
    if (found instanceof Error) vi.mocked(lookupFriend).mockRejectedValue(found)
    else vi.mocked(lookupFriend).mockResolvedValue(found)
    type(host.querySelector('input')!, address)
    await act(() => vi.advanceTimersByTimeAsync(400))
  }

  it('says a request to someone on another server went there, and when they become friends', async () => {
    await lookUp('bob@b.localhost:3102', bob)
    send()
    expect(askFriend).toHaveBeenCalledWith('@bob@b.localhost:3102', undefined)
    await act(async () => answer.resolve({ ...bob, friendship: 'requested', since: '2026-12-13T00:00:00Z' }))
    expect(text()).toContain("Your request went to b.localhost:3102. You'll be friends once Bob accepts it.")
  })

  it('shows why another server cannot be asked', async () => {
    await lookUp('bob@b.localhost:3102', bob)
    send()
    const why = "Other servers can't see your profile, because it is visible only to people signed in here."
    await act(async () => answer.reject(new ApiError(422, 'PROFILE_NOT_FEDERATED', why)))
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(why)
  })

  it('tells nobody by that name on another server from a server that does not answer', async () => {
    await lookUp('bobby@b.localhost:3102', new ApiError(404, 'ACTOR_NOT_FOUND', 'Nobody has that name on that server.'))
    expect(text()).toContain("There's no @bobby on b.localhost:3102. Check the name.")
    expect(retryButton()).toBeUndefined()

    await lookUp('bob@c.localhost:3103', new ApiError(502, 'SERVER_UNREACHABLE', "That server isn't answering. Try again later."))
    expect(text()).toContain("That server isn't answering. Try again later.")
    expect(lookupFriend).toHaveBeenLastCalledWith('bob@c.localhost:3103')
    vi.mocked(lookupFriend).mockClear()
    act(() => retryButton()!.click())
    await act(() => vi.advanceTimersByTimeAsync(400))
    expect(lookupFriend).toHaveBeenCalledWith('bob@c.localhost:3103')
  })
})
