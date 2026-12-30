import { platform, setPlatform } from '@pletyvo/api-client/platform'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startLiveNotifications } from './liveNotifications'
import { onMessageEvent, type MessageEvent } from './messages/events'
import { refreshUnreadMessages } from './messages/unread'
import { dismissedElsewhere, notificationsChanged, readElsewhere, refreshCount } from './notifications'

vi.mock('@pletyvo/api-client/api', () => ({ refreshSession: vi.fn(() => Promise.resolve(null)) }))
vi.mock('@pletyvo/api-client/session', () => ({ accessToken: () => 'token' }))
vi.mock('./messages/unread', () => ({ refreshUnreadMessages: vi.fn(() => Promise.resolve()) }))
vi.mock('./notifications', () => ({
  dismissedElsewhere: vi.fn(() => Promise.resolve()),
  notificationsChanged: vi.fn(() => Promise.resolve()),
  readElsewhere: vi.fn(() => Promise.resolve()),
  refreshCount: vi.fn(() => Promise.resolve()),
}))

/** A tab that is shown and hidden by `show`. */
function tab() {
  let shown = true
  const listeners = new Set<() => void>()
  return {
    visible: { now: () => shown, onChange: (changed: () => void) => (listeners.add(changed), () => void listeners.delete(changed)) },
    show: (now: boolean) => {
      shown = now
      for (const changed of listeners) changed()
    },
  }
}

describe('startLiveNotifications', () => {
  let stop = () => {}

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(notificationsChanged).mockClear()
    vi.mocked(refreshCount).mockReset().mockResolvedValue()
    vi.mocked(refreshUnreadMessages).mockReset().mockResolvedValue()
  })

  afterEach(() => {
    stop()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it("asks for the bell's lines with the count once a minute while there's no stream", async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 503 }))))
    stop = startLiveNotifications()
    await vi.advanceTimersByTimeAsync(60_000 - 1)
    expect(refreshCount).toHaveBeenCalledTimes(1)
    expect(notificationsChanged).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(notificationsChanged).toHaveBeenCalledTimes(1)
  })

  it('reads the conversations and the chat on screen again once a minute while there is no stream', async () => {
    const heard: MessageEvent[] = []
    const off = onMessageEvent((event) => heard.push(event))
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 503 }))))
    stop = startLiveNotifications()
    await vi.advanceTimersByTimeAsync(60_000)
    off()
    expect(heard).toEqual([{ event: 'resync' }])
  })

  it('asks for nothing more while the stream is open: it says what changed', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(new ReadableStream<Uint8Array>(), { status: 200 }))))
    stop = startLiveNotifications()
    await vi.advanceTimersByTimeAsync(0)
    // Once, as the stream opened.
    expect(notificationsChanged).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(notificationsChanged).toHaveBeenCalledTimes(1)
  })

  it('asks for the count and the badges first, then opens the stream, at the start and when the tab comes back', async () => {
    const { visible, show } = tab()
    const before = platform()
    setPlatform({ ...before, visible })
    try {
      const order: string[] = []
      vi.mocked(refreshCount).mockImplementation(async () => void order.push('count'))
      vi.mocked(refreshUnreadMessages).mockImplementation(async () => void order.push('badges'))
      const fetch = vi.fn((_url: string, { signal }: RequestInit) => {
        order.push('stream')
        signal!.addEventListener('abort', () => order.push('closed'))
        return Promise.resolve(new Response(new ReadableStream<Uint8Array>(), { status: 503 }))
      })
      vi.stubGlobal('fetch', fetch)
      stop = startLiveNotifications()
      expect(order).toEqual(['count', 'badges', 'stream'])
      order.length = 0
      show(false)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      // A hidden tab holds no stream and asks for nothing.
      expect(order).toEqual(['closed'])
      expect(notificationsChanged).not.toHaveBeenCalled()
      order.length = 0
      show(true)
      expect(order).toEqual(['count', 'badges', 'stream'])
      stop()
      order.length = 0
      show(false)
      show(true)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(order).toEqual([])
      expect(notificationsChanged).not.toHaveBeenCalled()
    } finally {
      setPlatform(before)
    }
  })

  it('takes a line dismissed in another tab off the list, and reads one read there', async () => {
    const events = 'event: dismissed\ndata: {"id":"01"}\n\nevent: read\ndata: {"id":"02"}\n\n'
    const body = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(new TextEncoder().encode(events)) })
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(body, { status: 200 }))))
    stop = startLiveNotifications()
    await vi.advanceTimersByTimeAsync(0)
    expect(dismissedElsewhere).toHaveBeenCalledWith('01')
    expect(readElsewhere).toHaveBeenCalledWith({ id: '02' })
  })

  it('passes on what changed in conversations, and asks for the message badges', async () => {
    const heard: MessageEvent[] = []
    const off = onMessageEvent((event) => heard.push(event))
    const events =
      'event: message\ndata: {"conversationId":"c1","messageId":"m1"}\n\n' +
      'event: chat_key\ndata: {"conversationId":"c1","keyId":"k1"}\n\nevent: unknown\ndata: {}\n\n'
    const body = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(new TextEncoder().encode(events)) })
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(body, { status: 200 }))))
    stop = startLiveNotifications()
    await vi.advanceTimersByTimeAsync(0)
    off()
    expect(heard).toEqual([
      { event: 'resync' },
      { event: 'message', conversationId: 'c1', messageId: 'm1' },
      { event: 'chat_key', conversationId: 'c1', keyId: 'k1' },
    ])
    expect(refreshUnreadMessages).toHaveBeenCalled()
  })
})
