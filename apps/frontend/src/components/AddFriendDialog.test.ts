import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { askFriend, lookupFriend } from '../lib/friends'
import type { FriendLookup, FriendView } from '../lib/views'
import { AddFriendDialog } from './AddFriendDialog'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/friends')>()),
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

  const note = () => host.querySelector('textarea')
  const send = () => act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())

  it('keeps the note as sent while the request is on its way', async () => {
    type(note()!, 'Hi, it is Olena from the choir')
    expect(note()!.readOnly).toBe(false)
    send()
    expect(askFriend).toHaveBeenCalledWith('@olena@example.org', 'Hi, it is Olena from the choir')
    expect(note()!.readOnly).toBe(true)
    await act(async () => answer.resolve({ ...olena, friendship: 'requested', since: '2026-12-12T00:00:00Z' }))
    expect(note()).toBeNull()
  })

  it('lets the note be edited again when sending fails', async () => {
    type(note()!, 'Hi')
    send()
    await act(async () => answer.reject(new Error('offline')))
    expect(note()!.readOnly).toBe(false)
    expect(note()!.value).toBe('Hi')
  })
})
