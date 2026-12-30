import type { Device } from '@pletyvo/core/e2ee/device'
import { MyProfileContext, type MyProfile, type MyProfileStore } from '@pletyvo/core/myProfile'
import type { Conversation } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { ConversationList } from './ConversationList'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const { items, previews } = vi.hoisted(() => ({ items: { now: [] as unknown[] }, previews: { now: new Map<string, unknown>() } }))
vi.mock('@pletyvo/core/messages/conversations', () => ({
  useConversations: () => ({ status: 'ready', items: items.now, more: 'done', retry: () => {}, loadMore: () => {} }),
}))
vi.mock('@pletyvo/core/messages/previews', () => ({ usePreviews: () => previews.now, wantPreview: () => {} }))

const conversation = (state: Conversation['state']) =>
  ({
    id: 'c1',
    state,
    with: { id: 'https://example.com/users/taras', type: 'person', username: 'taras', handle: '@taras@example.com', displayName: 'Taras' },
    unreadCount: 0,
    lastMessageAt: null,
    blockedByMe: false,
  }) as unknown as Conversation

describe('ConversationList', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  function render(state: Conversation['state'], path: string) {
    items.now = [conversation(state)]
    const store = { profile: { username: 'olena', handle: '@olena@example.org' } as MyProfile, save: vi.fn() } as MyProfileStore
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
          createElement(MyProfileContext, { value: store }, createElement(ConversationList, { device: {} as Device })),
        ),
      ),
    )
    return host.querySelector('a[href^="/messages/c1"]')!.textContent!
  }

  const read = { messageId: 'm1', mine: false, files: 0, expiresAt: null, readout: { status: 'ok', payload: { v: 1, type: 'text', text: 'Hi there', attachments: [] } } }
  const times = (text: string, part: string) => text.split(part).length - 1

  it("says which server a request comes from, beside what it says and before that's read", () => {
    previews.now = new Map([['c1', read]])
    const row = render('request_received', '/messages?list=requests')
    expect(row).toContain('Hi there')
    expect(times(row, '@taras@example.com')).toBe(1)

    previews.now = new Map()
    expect(times(render('request_received', '/messages?list=requests'), '@taras@example.com')).toBe(1)
  })

  it('leaves the address out of a chat whose message is read', () => {
    previews.now = new Map([['c1', read]])
    expect(render('accepted', '/messages')).not.toContain('@taras@example.com')
  })
})
