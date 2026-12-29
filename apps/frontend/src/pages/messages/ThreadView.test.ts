import { act, createElement, type ReactNode, StrictMode, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import type { Device } from '../../lib/e2ee/device'
import type { Conversation } from '../../lib/messages/api'
import { leaveSound, takeSound } from '../../lib/messages/playback'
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

async function open(other: ActorSummary, over: Partial<ThreadState> = {}, within = (view: ReactNode) => view) {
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
      within(
        createElement(
          MyProfileContext,
          { value: store },
          createElement(MemoryRouter, { initialEntries: ['/messages/c1'] }, createElement(ThreadView, { device, id: 'c1' })),
        ),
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

describe('ThreadView: how long messages are kept', () => {
  const olena = person('olena', 'pletyvo.example', 'Olena')
  const note = () => [...container.querySelectorAll('p')].find((p) => p.textContent?.includes('New messages here are deleted'))
  const change = () => [...(note()?.querySelectorAll('button') ?? [])].find((button) => button.textContent === 'Change')
  const kept = (messageRetention: string, over: Partial<Conversation> = {}) =>
    open(olena, { conversation: { ...conversationWith(olena), messageRetention, ...over } })

  beforeEach(() => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
  })

  it('says it at the start of the chat, with the way to change it', async () => {
    await kept('90d')
    expect(note()!.textContent).toContain('New messages here are deleted for both of you after 90 days.')
    act(() => change()!.click())
    expect(container.querySelector('dialog[open]')!.textContent).toContain('Delete messages')
  })

  it('says nothing where messages are kept', async () => {
    await kept('0')
    expect(note()).toBeUndefined()
  })

  it.each([
    ['a request not answered yet', { state: 'request_received' as const }],
    ['a person blocked', { blockedByMe: true }],
  ])('says it without a way to change it where the chat menu has none: %s', async (_, over) => {
    await kept('90d', over)
    expect(note()).toBeDefined()
    expect(change()).toBeUndefined()
  })
})

describe('ThreadView: what a screen reader hears', () => {
  const olena = person('olena', 'pletyvo.example', 'Olena')
  const said = (id: string, text: string, mine = false) =>
    ({
      kind: 'row',
      id,
      row: { id, mine, createdAt: '2026-12-01T10:00:00.000Z', attachments: [] },
      readout: { status: 'ok', payload: { v: 1, type: 'text', text, sentAt: '', attachments: [] } },
      reactions: [],
    }) as unknown as Shown
  const heard = () => container.querySelector('p[role="status"].visually-hidden')!.textContent

  it('gets the messages as a list', async () => {
    await open(olena, { messages: [said('1', 'Hi'), said('2', 'Hello', true)] })
    const items = [...container.querySelectorAll('ol[class*=messages] > li')]
    expect(items.map((item) => item.textContent).filter((text) => /Hi|Hello/.test(text!))).toHaveLength(2)
  })

  it('hears a message that comes while the chat is open at its end', async () => {
    await open(olena, { messages: [said('1', 'Hi')] })
    // What was there when it opened is read, not announced.
    expect(heard()).toBe('')
    await open(olena, { messages: [said('1', 'Hi'), said('2', 'We leave at **nine**')] })
    expect(heard()).toBe('New message from Olena: We leave at nine')
  })

  it('hears how many came when several did at once', async () => {
    await open(olena, { messages: [said('1', 'Hi')] })
    await open(olena, { messages: [said('1', 'Hi'), said('2', 'a'), said('3', 'b')] })
    expect(heard()).toBe('2 new messages')
  })

  it("isn't told of the person's own, nor of older ones that load above", async () => {
    await open(olena, { messages: [said('5', 'Hi')] })
    await open(olena, { messages: [said('4', 'older'), said('5', 'Hi'), said('6', 'mine', true)] })
    expect(heard()).toBe('')
  })

  it('hears that one came, though it cannot be read yet', async () => {
    await open(olena, { messages: [said('1', 'Hi')] })
    await open(olena, { messages: [said('1', 'Hi'), { ...said('2', ''), readout: { status: 'waiting' } } as Shown] })
    expect(heard()).toBe('New message from Olena')
  })
})

describe('ThreadView: a round video', () => {
  it('can be saved whatever is said with it', async () => {
    const type = 'video/mp4; pletyvo-size=480x480; pletyvo-seconds=3; pletyvo-round=1'
    for (const text of ['', 'Look at this']) {
      await open(person('olena', 'pletyvo.example', 'Olena'), {
        messages: [
          {
            kind: 'row',
            id: '1',
            row: { id: '1', mine: false, conversationId: 'c1', createdAt: '2026-12-01T10:00:00.000Z', attachments: [{ id: 'f', ref: 'f', size: 1 }] },
            readout: { status: 'ok', payload: { type: 'text', text, attachments: [{ id: 'f', key: 'k', name: 'v.mp4', type, size: 1 }] } },
            reactions: [],
          } as unknown as Shown,
        ],
      })
      if (!container.querySelector('[role="menu"]')) await act(async () => container.querySelector<HTMLElement>('button[aria-label="Message actions"]')!.click())
      expect([...container.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toContain('Save')
    }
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

  // From the "New conversation" dialog: its keyboard is still open as the thread comes up.
  it('opens at the end when the keyboard takes its part right away, and effects run twice', async () => {
    ;[content, visible] = [2000, 600]
    function Keyboard({ children }: { children: ReactNode }) {
      useEffect(() => {
        visible = 300
        scroller().scrollTop = 0
      }, [])
      return children
    }
    await open(olena, { messages: [said('1')] }, (view) => createElement(StrictMode, null, createElement(Keyboard, null, view)))
    await scrolled(0)
    resized()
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

  it('leaves a round video in view that was just pressed, and offers the way to what came meanwhile', async () => {
    ;[content, visible] = [2000, 600]
    await open(olena, { messages: [said('1')] })
    await scrolled(1400)
    takeSound('round')
    content = 2300
    await open(olena, { messages: [said('1'), said('2')] })
    expect(scroller().scrollTop).toBe(1400)
    expect(jump()?.getAttribute('aria-label')).toContain('1')
    leaveSound('round')
  })

  it('shows all of the last message when it gets taller, as one does that was not sent', async () => {
    ;[content, visible] = [2000, 600]
    await open(olena, { messages: [said('1')] })
    await scrolled(1400)
    content = 2020
    resized()
    expect(scroller().scrollTop).toBe(2020)
  })

  it('shows why a message was not sent, and the way to send it again, as soon as it is refused', async () => {
    ;[content, visible] = [2000, 600]
    const mine = (state: 'sending' | 'failed') =>
      ({
        kind: 'outgoing',
        id: 'x',
        outgoing: { clientId: 'x', text: 'Hi', files: [], state, progress: null, error: null, startedAt: '2026-12-01T10:00:00.000Z' },
      }) as unknown as Shown
    await open(olena, { messages: [said('1'), mine('sending')] })
    await scrolled(1400)
    content = 2035
    await open(olena, { messages: [said('1'), mine('failed')] })
    resized()
    expect(scroller().scrollTop).toBe(2035)
  })

  it('leaves someone reading where they are when a message below gets taller', async () => {
    ;[content, visible] = [2000, 600]
    await open(olena, { messages: [said('1')] })
    await scrolled(500)
    content = 2020
    resized()
    expect(scroller().scrollTop).toBe(500)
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
