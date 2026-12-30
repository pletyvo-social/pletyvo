import type { Conversation } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listConversations } from './api'
import { type ConversationList, readShown, useConversations } from './conversations'
import { emitMessageEvent, type MessageEvent } from './events'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const all = Array.from({ length: 120 }, (_, i) => ({ id: `c${String(i).padStart(3, '0')}` }) as Conversation)

/** What each answer waits for before it comes. */
let gate: () => Promise<void> = () => Promise.resolve()

vi.mock('./api', () => ({
  listConversations: vi.fn(async (_list: string, limit: number, cursor?: string) => {
    await gate()
    const from = cursor ? all.findIndex((c) => c.id === cursor) + 1 : 0
    const items = all.slice(from, from + limit)
    return { items, nextCursor: from + limit < all.length ? items.at(-1)!.id : null }
  }),
}))

describe('readShown', () => {
  it('reads again as many conversations as are shown, past one request’s 50', async () => {
    const page = await readShown('chats', 70)

    expect(page.items.map((c) => c.id)).toEqual(all.slice(0, 70).map((c) => c.id))
    expect(page.nextCursor).toBe('c069')
    expect(vi.mocked(listConversations).mock.calls.map(([, limit]) => limit)).toEqual([50, 20])
  })

  it('reads a page at least', async () => {
    vi.mocked(listConversations).mockClear()
    expect((await readShown('requests', 0)).items).toHaveLength(20)
  })
})

describe('useConversations', () => {
  let root: Root
  let list: ConversationList
  /** Holds the answers back, to give them one by one; null: they come at once. */
  let held: (() => void)[] | null

  function Probe({ of }: { of: 'chats' | 'requests' }) {
    list = useConversations(of)
    return null
  }

  const show = (of: 'chats' | 'requests' = 'chats') => act(async () => root.render(createElement(Probe, { of })))
  const says = (event: MessageEvent, ms = 1000) =>
    act(async () => {
      emitMessageEvent(event)
      await vi.advanceTimersByTimeAsync(ms)
    })
  const message = { event: 'message', conversationId: 'c001', messageId: 'm2' } as const
  /** What was asked for since the last look: how many, after which one. */
  const asked = () => {
    const calls = vi.mocked(listConversations).mock.calls.map(([of, limit, cursor]) => [of, limit, cursor ?? null])
    vi.mocked(listConversations).mockClear()
    return calls
  }
  const ids = (from: number, to: number) => all.slice(from, to).map((c) => c.id)
  const shown = () => list.items.map((c) => c.id)
  /** Lets the answer at `at` of those held back through. */
  const release = (at = 0) => act(async () => held!.splice(at, 1)[0]())

  beforeEach(() => {
    vi.useFakeTimers()
    held = null
    vi.mocked(listConversations).mockClear()
    gate = () => (held ? new Promise<void>((resolve) => held!.push(resolve)) : Promise.resolve())
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => {
    act(() => root.unmount())
    gate = () => Promise.resolve()
    vi.useRealTimers()
  })

  it('reads the list again for a message, and not for a reaction', async () => {
    await show()
    expect(asked()).toEqual([['chats', 20, null]])
    await says({ event: 'message_reaction', conversationId: 'c001', messageId: 'm1' })
    expect(asked()).toEqual([])
    await says(message)
    expect(asked()).toEqual([['chats', 20, null]])
  })

  it('reads a burst of events once, as many as are shown', async () => {
    await show()
    await act(async () => list.loadMore())
    await act(async () => list.loadMore())
    expect(shown()).toEqual(ids(0, 60))
    asked()
    for (let i = 0; i < 5; i += 1) await says(message, 100)
    expect(asked()).toEqual([])
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))
    expect(asked()).toEqual([
      ['chats', 50, null],
      ['chats', 10, 'c049'],
    ])
    expect(list.status).toBe('ready')
  })

  it('still adds a page that comes after such a read', async () => {
    await show()
    held = []
    await act(async () => list.loadMore())
    expect(list.more).toBe('loading')
    await says(message)
    // The list read again comes first, then the page asked for before it.
    await release(1)
    expect(shown()).toEqual(ids(0, 20))
    await release(0)
    expect(shown()).toEqual(ids(0, 40))
    expect(list.more).toBe('idle')
  })

  it('keeps the list when a quiet read fails, and says so only when it opens', async () => {
    const lost = new Error('lost')
    vi.mocked(listConversations).mockRejectedValueOnce(lost)
    await show()
    expect(list).toMatchObject({ status: 'failed', error: lost, items: [] })
    await act(async () => list.retry())
    expect(list.status).toBe('ready')
    vi.mocked(listConversations).mockRejectedValueOnce(lost)
    await act(async () => list.reload())
    expect(list.status).toBe('ready')
    expect(shown()).toEqual(ids(0, 20))
  })

  it('says that the list couldn’t be read, also when an event asked for it again meanwhile', async () => {
    held = []
    await show()
    await says(message)
    expect(asked()).toHaveLength(2)
    gate = () => Promise.reject(new Error('lost'))
    await act(async () => list.reload())
    expect(list).toMatchObject({ status: 'failed', items: [] })
    // The answers it no longer waits for change nothing.
    await release()
    await release()
    expect(list.status).toBe('failed')
  })

  it('drops an event for the list it leaves: the other one is being read already', async () => {
    await show('chats')
    asked()
    await says(message, 100)
    await show('requests')
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)))
    expect(asked()).toEqual([['requests', 20, null]])
  })

  it('starts the other list from "loading"', async () => {
    await show('chats')
    held = []
    await show('requests')
    expect(list).toMatchObject({ status: 'loading', items: [] })
    await release()
    expect(list.status).toBe('ready')
    expect(asked()).toEqual([
      ['chats', 20, null],
      ['requests', 20, null],
    ])
  })
})
