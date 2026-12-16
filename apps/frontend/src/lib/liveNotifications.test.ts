import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isAppPath } from './appPath'
import { nextAttempt, parseSse, retryDelay, startLiveNotifications } from './liveNotifications'
import { onMessageEvent, type MessageEvent } from './messages/events'
import { refreshUnreadMessages } from './messages/unread'
import { dismissedElsewhere, notificationsChanged, readElsewhere, refreshCount } from './notifications'

vi.mock('./api', () => ({ refreshSession: vi.fn(() => Promise.resolve(null)) }))
vi.mock('./session', () => ({ accessToken: () => 'token' }))
vi.mock('./messages/unread', () => ({ refreshUnreadMessages: vi.fn(() => Promise.resolve()) }))
vi.mock('./notifications', () => ({
  dismissedElsewhere: vi.fn(() => Promise.resolve()),
  notificationsChanged: vi.fn(() => Promise.resolve()),
  readElsewhere: vi.fn(() => Promise.resolve()),
  refreshCount: vi.fn(() => Promise.resolve()),
}))

describe('parseSse', () => {
  it('reads whole events, and keeps an unfinished one for later', () => {
    const { events, rest } = parseSse(
      ': connected\n\nevent: notification\ndata: {"id":"1"}\n\nevent: read\ndata: {"upTo":"2"}\n\nevent: rea',
    )
    expect(events).toEqual([
      { event: 'notification', data: '{"id":"1"}' },
      { event: 'read', data: '{"upTo":"2"}' },
    ])
    expect(rest).toBe('event: rea')
  })

  it('skips comments, and takes CRLF line ends', () => {
    expect(parseSse(': ping\r\n\r\nevent: read\r\ndata: {}\r\n\r\n')).toEqual({
      events: [{ event: 'read', data: '{}' }],
      rest: '',
    })
  })
})

describe('retryDelay', () => {
  it('doubles from a second, up to a minute', () => {
    expect([0, 1, 2, 5, 6, 20].map(retryDelay)).toEqual([1000, 2000, 4000, 32_000, 60_000, 60_000])
  })
})

describe('nextAttempt', () => {
  it('reconnects at once after a stream that lasted, and counts a failure otherwise', () => {
    expect(nextAttempt(3, { failed: false, livedMs: 15 * 60_000 })).toBe(0)
    expect(nextAttempt(0, { failed: true, livedMs: 0 })).toBe(1)
  })

  it('counts a stream the server ended at once as a failure, so it never spins', () => {
    expect(nextAttempt(0, { failed: false, livedMs: 200 })).toBe(1)
    expect(nextAttempt(4, { failed: false, livedMs: 200 })).toBe(5)
  })
})

describe('startLiveNotifications', () => {
  let stop = () => {}

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(notificationsChanged).mockClear()
    vi.mocked(refreshCount).mockClear()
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

describe('isAppPath', () => {
  it("takes the app's own paths only", () => {
    expect(isAppPath('/u/olena')).toBe(true)
    expect(isAppPath('/notifications')).toBe(true)
    expect(isAppPath('//evil.example/x')).toBe(false)
    expect(isAppPath('/\\evil.example')).toBe(false)
    expect(isAppPath('https://evil.example')).toBe(false)
    expect(isAppPath('u/olena')).toBe(false)
  })
})
