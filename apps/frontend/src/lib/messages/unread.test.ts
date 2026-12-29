import { beforeEach, describe, expect, it, vi } from 'vitest'
import { unreadMessages } from './api'
import { emitMessageEvent } from './events'
import { refreshUnreadMessages, unreadNow } from './unread'

vi.mock('./api', () => ({ unreadMessages: vi.fn(async () => ({ messages: 0, requests: 0 })) }))

describe('unread message counts', () => {
  beforeEach(() => {
    vi.mocked(unreadMessages).mockClear()
  })

  it('are asked for again when a message is taken back: an unread one counts no more', () => {
    emitMessageEvent({ event: 'message_deleted', conversationId: 'c1', messageId: 'm1' })
    expect(unreadMessages).toHaveBeenCalledTimes(1)
  })

  it('are shown again when only the invitations to groups changed', async () => {
    vi.mocked(unreadMessages).mockResolvedValueOnce({ messages: 0, requests: 0, invitations: 1 })
    await refreshUnreadMessages()
    expect(unreadNow()).toEqual({ messages: 0, requests: 0, invitations: 1 })
    vi.mocked(unreadMessages).mockResolvedValueOnce({ messages: 0, requests: 0 })
    await refreshUnreadMessages()
    expect(unreadNow()).toEqual({ messages: 0, requests: 0 })
  })

  it('are not asked for again for a chat key', () => {
    emitMessageEvent({ event: 'chat_key', conversationId: 'c1', keyId: 'k1' })
    expect(unreadMessages).not.toHaveBeenCalled()
  })

  it('are not asked for again for a reaction: it counts as nothing unread', () => {
    emitMessageEvent({ event: 'message_reaction', conversationId: 'c1', messageId: 'm1' })
    expect(unreadMessages).not.toHaveBeenCalled()
  })
})
