import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { type Conversation, listConversations } from './api'
import { readShown, useConversations } from './conversations'
import { emitMessageEvent } from './events'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const all = Array.from({ length: 120 }, (_, i) => ({ id: `c${String(i).padStart(3, '0')}` }) as Conversation)

vi.mock('./api', () => ({
  listConversations: vi.fn(async (_list: string, limit: number, cursor?: string) => {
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
  it('reads the list again for a message, and not for a reaction', async () => {
    vi.useFakeTimers()
    try {
      function Probe() {
        useConversations('chats')
        return null
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(createElement(Probe)))
      vi.mocked(listConversations).mockClear()
      await act(async () => {
        emitMessageEvent({ event: 'message_reaction', conversationId: 'c001', messageId: 'm1' })
        await vi.advanceTimersByTimeAsync(1000)
      })
      expect(listConversations).not.toHaveBeenCalled()
      await act(async () => {
        emitMessageEvent({ event: 'message', conversationId: 'c001', messageId: 'm2' })
        await vi.advanceTimersByTimeAsync(1000)
      })
      expect(listConversations).toHaveBeenCalled()
      act(() => root.unmount())
    } finally {
      vi.useRealTimers()
    }
  })
})
