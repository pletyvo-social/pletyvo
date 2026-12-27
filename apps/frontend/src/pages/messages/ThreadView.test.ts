import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import type { Device } from '../../lib/e2ee/device'
import type { Conversation } from '../../lib/messages/api'
import { type Shown, type Thread, threadOf, type ThreadState, useThread } from '../../lib/messages/thread'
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
let opened: { markRead: ReturnType<typeof vi.fn> }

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

async function open(other: ActorSummary, over: Partial<ThreadState> = {}) {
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
    ...over,
  }
  const thread = { snapshot: () => state, markRead: vi.fn(async () => {}), open: vi.fn(async () => {}) }
  vi.mocked(threadOf).mockReturnValue(thread as unknown as Thread)
  vi.mocked(useThread).mockReturnValue(state)
  const device = { acceptedRecordOf: () => null } as unknown as Device
  opened = thread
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

describe('ThreadView: the place in the thread', () => {
  // jsdom lays nothing out: the heights are set here.
  let content = 0
  let visible = 0
  let resized: () => void
  const scroller = () => container.querySelector<HTMLElement>('[class*=scroller]')!
  const said = (id: string, mine = false) =>
    ({
      kind: 'row',
      id,
      row: { id, mine, createdAt: '2026-12-01T10:00:00.000Z', attachments: [] },
      readout: { status: 'waiting' },
      reactions: [],
    }) as unknown as Shown

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback
        }
        observe() {}
        disconnect() {}
      },
    )
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => content)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => visible)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const scrollTo = (top: number) => {
    scroller().scrollTop = top
    scroller().dispatchEvent(new Event('scroll'))
  }

  const olena = person('olena', 'pletyvo.example', 'Olena')
  const jump = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Jump"]')
  const scrolled = (top: number) => act(async () => scrollTo(top))
  const frame = () => act(async () => void (await new Promise((resolve) => requestAnimationFrame(resolve))))

  it('stays at the newest message when the keyboard takes part of the height', async () => {
    ;[content, visible] = [2000, 600]
    await open(person('olena', 'pletyvo.example', 'Olena'), { messages: [said('1')] })
    scrollTo(1400)
    visible = 300
    resized()
    await frame()
    expect(scroller().scrollTop).toBe(2000)
  })

  // On an iPhone the page can be at the end by its own count while the screen shows another place.
  it('tells the browser the end in two steps, as a place it already has is not passed on', async () => {
    ;[content, visible] = [2000, 300]
    await open(olena, { messages: [said('1')] })
    await scrolled(1700)
    visible = 600
    resized()
    expect(scroller().scrollTop).toBe(1399)
    await frame()
    expect(scroller().scrollTop).toBe(2000)
  })

  it.each([
    ['before the new height is seen to', true],
    ['after it', false],
  ])('goes back to the end when the browser moves the thread as the keyboard opens: %s', async (_, before) => {
    ;[content, visible] = [2000, 600]
    await open(olena, { messages: [said('1')] })
    await scrolled(1400)
    visible = 300
    if (before) await scrolled(0)
    resized()
    await frame()
    if (!before) await scrolled(0)
    await frame()
    expect(scroller().scrollTop).toBe(2000)
    expect(jump()).toBeNull()
  })

  it('goes back to the place of someone reading, too', async () => {
    ;[content, visible] = [2000, 600]
    await open(olena, { messages: [said('1')] })
    await scrolled(500)
    visible = 300
    resized()
    await scrolled(0)
    expect(scroller().scrollTop).toBe(800)
  })

  it('leaves the thread to the person who scrolls it while the keyboard opens, and to anyone later', async () => {
    ;[content, visible] = [2000, 600]
    await open(olena, { messages: [said('1')] })
    await scrolled(1400)
    visible = 300
    resized()
    await frame()
    scroller().dispatchEvent(new Event('touchmove', { bubbles: true }))
    await scrolled(700)
    expect(scroller().scrollTop).toBe(700)
    expect(jump()).not.toBeNull()

    visible = 600
    resized()
    const later = performance.now() + 1000
    vi.spyOn(performance, 'now').mockReturnValue(later)
    await scrolled(100)
    expect(scroller().scrollTop).toBe(100)
  })

  it('keeps the last message in view for someone who scrolled up to read', async () => {
    ;[content, visible] = [2000, 600]
    await open(person('olena', 'pletyvo.example', 'Olena'), { messages: [said('1')] })
    scrollTo(500)
    visible = 300
    resized()
    expect(scroller().scrollTop).toBe(800)
    scrollTo(800)
    visible = 600
    resized()
    expect(scroller().scrollTop).toBe(500)
  })

  it('keeps the place when older messages come in above', async () => {
    ;[content, visible] = [2000, 600]
    await open(person('olena', 'pletyvo.example', 'Olena'), { messages: [said('5')] })
    scrollTo(100)
    content = 3000
    await open(person('olena', 'pletyvo.example', 'Olena'), { messages: [said('4'), said('5')] })
    expect(scroller().scrollTop).toBe(1100)
  })

  it('reads new messages only once the person is back at the end', async () => {
    ;[content, visible] = [2000, 600]
    await open(olena, { messages: [said('1')] })
    expect(opened.markRead).toHaveBeenCalled()
    await scrolled(500)
    content = 2100
    await open(olena, { messages: [said('1'), said('2')] })
    expect(scroller().scrollTop).toBe(500)
    expect(opened.markRead).not.toHaveBeenCalled()
    await scrolled(1500)
    expect(opened.markRead).toHaveBeenCalled()
  })

  it('offers the way back to the end, with how many of theirs came meanwhile', async () => {
    ;[content, visible] = [2000, 600]
    await open(olena, { messages: [said('5')] })
    expect(jump()).toBeNull()
    await scrolled(500)
    expect(jump()!.getAttribute('aria-label')).toBe('Jump to the latest message')
    // Older ones that load above, and the person's own from another device, are not new.
    await open(olena, { messages: [said('4'), said('5'), said('6'), said('7', true), said('8')] })
    expect(jump()!.getAttribute('aria-label')).toBe('Jump to 2 new messages')
    expect(container.querySelector('[role="status"]')!.textContent).toBe('2 new messages')
    const scrollTo = vi.fn()
    scroller().scrollTo = scrollTo
    await act(async () => jump()!.click())
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 2000 }))
    await scrolled(1400)
    expect(jump()).toBeNull()
  })

  it('leaves someone reading where they are when a message comes while one of their own is not sent', async () => {
    ;[content, visible] = [2000, 600]
    const failed = {
      kind: 'outgoing',
      id: 'x',
      outgoing: { clientId: 'x', text: 'Hi', files: [], state: 'failed', progress: null, error: null, startedAt: '2026-12-01T10:00:00.000Z' },
    } as unknown as Shown
    await open(olena, { messages: [said('1'), failed] })
    await scrolled(500)
    await open(olena, { messages: [said('1'), said('2'), failed] })
    expect(scroller().scrollTop).toBe(500)
  })

  it('goes to a message just sent, also when older ones come in with it', async () => {
    ;[content, visible] = [2000, 600]
    const sent = {
      kind: 'outgoing',
      id: 'x',
      outgoing: { clientId: 'x', text: 'Hi', files: [], state: 'sending', progress: null, error: null, startedAt: '2026-12-01T10:00:00.000Z' },
    } as unknown as Shown
    await open(olena, { messages: [said('5')] })
    await scrolled(100)
    content = 3100
    await open(olena, { messages: [said('4'), said('5'), sent] })
    expect(scroller().scrollTop).toBe(3100)
  })

  it.each([
    ['the keyboard closes', () => (visible = 600)],
    ['messages expire', () => (content = 250)],
  ])('is at the end once all of the thread fits, though nothing scrolled: %s', async (_, change) => {
    ;[content, visible] = [500, 300]
    await open(olena, { messages: [said('1')] })
    await scrolled(0)
    expect(jump()).not.toBeNull()
    await open(olena, { messages: [said('1'), said('2')] })
    expect(opened.markRead).not.toHaveBeenCalled()
    change()
    await act(async () => resized())
    expect(jump()).toBeNull()
    expect(opened.markRead).toHaveBeenCalled()
  })
})
