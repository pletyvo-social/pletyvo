import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import type { Device } from '../../lib/e2ee/device'
import type { Conversation } from '../../lib/messages/api'
import { type Thread, threadOf, type ThreadState, useThread } from '../../lib/messages/thread'
import { MyProfileContext, type MyProfileStore } from '../../lib/myProfile'
import type { ActorSummary } from '../../lib/views'
import { ThreadView } from './ThreadView'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The thread as it stands, without the device, the keys or the server.
vi.mock('../../lib/messages/thread', () => ({
  threadOf: vi.fn(),
  useThread: vi.fn(),
  setShownConversation: vi.fn(),
}))

const store = { profile: { username: 'admin', handle: '@admin@pletyvo.example', displayName: 'Admin' } } as unknown as MyProfileStore

const person = (username: string, server: string, displayName: string): ActorSummary => ({
  id: `id-${username}`,
  type: 'person',
  username,
  handle: `@${username}@${server}`,
  displayName,
  verified: false,
  url: `https://${server}/users/${username}`,
  avatar: null,
  persona: null,
})

const conversationWith = (other: ActorSummary): Conversation => ({
  id: 'c1',
  with: other,
  state: 'accepted',
  blockedByMe: false,
  lastMessageId: null,
  lastMessageAt: null,
  unreadCount: 0,
  messageRetention: '0',
  createdAt: '2026-12-01T00:00:00.000Z',
})

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await i18n.changeLanguage('en')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function open(other: ActorSummary) {
  const state: ThreadState = {
    conversation: conversationWith(other),
    status: 'ready',
    error: null,
    messages: [],
    hasOlder: false,
    olderStatus: 'idle',
    refreshing: false,
    changed: null,
    recordError: null,
  }
  const thread = { snapshot: () => state, markRead: vi.fn(async () => {}), open: vi.fn(async () => {}) }
  vi.mocked(threadOf).mockReturnValue(thread as unknown as Thread)
  vi.mocked(useThread).mockReturnValue(state)
  const device = { acceptedRecordOf: () => null } as unknown as Device
  await act(async () =>
    root.render(
      createElement(
        MyProfileContext,
        { value: store },
        createElement(MemoryRouter, { initialEntries: ['/messages/c1'] }, createElement(ThreadView, { device, id: 'c1' })),
      ),
    ),
  )
}

const nameLink = (name: string) => [...container.querySelectorAll('header a')].find((a) => a.textContent === name)

describe('ThreadView: the header', () => {
  it('opens the page of the person written with, here', async () => {
    await open(person('olena', 'pletyvo.example', 'Olena'))
    expect(nameLink('Olena')?.getAttribute('href')).toBe('/u/olena')
  })

  it('opens the page of a person of another server in the app too, by their address', async () => {
    await open(person('bob', 'b.example', 'Bob'))
    expect(nameLink('Bob')?.getAttribute('href')).toBe('/u/@bob@b.example')
  })
})
