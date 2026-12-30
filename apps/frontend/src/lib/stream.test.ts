import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { refreshSession } from './api'
import { platform, setPlatform } from './platform'
import { accessToken } from './session'
import { nextAttempt, openStream, parseSse, retryDelay, type SseEvent, type Stream } from './stream'

vi.mock('./api', () => ({ refreshSession: vi.fn() }))
vi.mock('./session', () => ({ accessToken: vi.fn() }))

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

describe('openStream', () => {
  const before = platform()
  let shown: boolean
  let changed: (() => void) | undefined
  let stream: Stream | undefined
  /** The streams asked for, with the token each went with, and how to answer them. */
  let asked: { token: string; signal: AbortSignal; answer: (status: number) => Body }[]
  let log: (string | SseEvent)[]

  type Body = { send: (part: string | Uint8Array<ArrayBuffer>) => Promise<unknown>; end: () => Promise<unknown>; lose: () => Promise<unknown> }
  const settled = () => vi.advanceTimersByTimeAsync(0)
  const show = (now: boolean) => {
    shown = now
    changed?.()
  }
  const open = async () => {
    stream = openStream({ opened: () => log.push('opened'), heard: (event) => log.push(event) })
    await settled()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(accessToken).mockReset().mockReturnValue('kept')
    vi.mocked(refreshSession).mockReset().mockResolvedValue('fresh')
    shown = true
    changed = undefined
    asked = []
    log = []
    setPlatform({
      ...before,
      visible: { now: () => shown, onChange: (told) => ((changed = told), () => void (changed = undefined)) },
    })
    vi.stubGlobal('fetch', (url: string, { headers, signal }: { headers: Record<string, string>; signal: AbortSignal }) => {
      expect(url).toBe('/api/v1/notifications/stream')
      return new Promise<Response>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        asked.push({
          token: headers.Authorization,
          signal,
          answer: (status) => {
            let controller!: ReadableStreamDefaultController<Uint8Array>
            const body = new ReadableStream<Uint8Array>({ start: (given) => void (controller = given) })
            signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')))
            resolve(new Response(body, { status }))
            return {
              send: (part) => (controller.enqueue(typeof part === 'string' ? new TextEncoder().encode(part) : part), settled()),
              end: () => (controller.close(), settled()),
              lose: () => (controller.error(new TypeError('Connection lost')), settled()),
            }
          },
        })
      })
    })
  })

  afterEach(() => {
    stream?.close()
    stream = undefined
    setPlatform(before)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('says that it opened, then hands over each event as it comes, whole', async () => {
    await open()
    expect(log).toEqual([])
    expect(stream!.connected()).toBe(false)
    const body = asked[0].answer(200)
    await settled()
    expect(log).toEqual(['opened'])
    expect(stream!.connected()).toBe(true)
    await body.send('event: read\ndata: {"id":"1"}\n\nevent: dismi')
    expect(log).toEqual(['opened', { event: 'read', data: '{"id":"1"}' }])
    await body.send('ssed\ndata: {}\n\n')
    expect(log.at(-1)).toEqual({ event: 'dismissed', data: '{}' })
    // A letter of two bytes, one in each part.
    const letters = new TextEncoder().encode('event: read\ndata: ї\n\n')
    const middle = letters.indexOf(0xd1) + 1
    await body.send(letters.slice(0, middle))
    await body.send(letters.slice(middle))
    expect(log.at(-1)).toEqual({ event: 'read', data: 'ї' })
  })

  it('goes with a fresh token when there is none', async () => {
    vi.mocked(accessToken).mockReturnValue(null)
    await open()
    expect(asked.map(({ token }) => token)).toEqual(['Bearer fresh'])
  })

  it('is not asked for while nobody is signed in', async () => {
    vi.mocked(accessToken).mockReturnValue(null)
    vi.mocked(refreshSession).mockResolvedValue(null)
    await open()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(asked).toEqual([])
    expect(refreshSession).toHaveBeenCalledTimes(1)
  })

  it('refreshes the session when the token is refused, and tries again', async () => {
    await open()
    asked[0].answer(401)
    await settled()
    expect(refreshSession).toHaveBeenCalledTimes(1)
    expect(log).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked).toHaveLength(2)
  })

  it('waits longer after each failure, and no longer once a stream lasted', async () => {
    await open()
    for (const wait of [1000, 2000, 4000]) {
      const before = asked.length
      asked[before - 1].answer(503)
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(asked).toHaveLength(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(asked).toHaveLength(before + 1)
    }
    const body = asked.at(-1)!.answer(200)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    await body.end()
    await settled()
    expect(asked).toHaveLength(5)
    expect(stream!.connected()).toBe(false)
  })

  it('waits a second when a stream that lasted breaks', async () => {
    await open()
    const body = asked[0].answer(200)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await body.lose()
    expect(stream!.connected()).toBe(false)
    await vi.advanceTimersByTimeAsync(999)
    expect(asked).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(asked).toHaveLength(2)
  })

  it('takes no hiding of the app for a failure', async () => {
    await open()
    for (let i = 0; i < 4; i++) {
      show(false)
      show(true)
      await settled()
    }
    expect(asked).toHaveLength(5)
    asked[4].answer(503)
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked).toHaveLength(6)
  })

  it('starts over when what it hands over cannot be taken', async () => {
    stream = openStream({
      opened: () => log.push('opened'),
      heard: ({ data }) => log.push(JSON.parse(data) as string),
    })
    await settled()
    const body = asked[0].answer(200)
    await settled()
    await body.send('event: read\ndata: {\n\n')
    expect(stream.connected()).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked).toHaveLength(2)
  })

  it('is closed while the app is hidden, and opens again when it is shown', async () => {
    await open()
    asked[0].answer(200)
    await settled()
    show(false)
    expect(stream!.connected()).toBe(false)
    expect(asked[0].signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(asked).toHaveLength(1)
    show(true)
    await settled()
    expect(asked).toHaveLength(2)
    expect(asked[1].signal.aborted).toBe(false)
  })

  it('is not opened by an app that starts hidden until it is shown', async () => {
    shown = false
    await open()
    expect(asked).toEqual([])
    show(true)
    await settled()
    expect(asked).toHaveLength(1)
  })

  it('is one at a time, however often the app is shown', async () => {
    await open()
    show(true)
    show(true)
    await settled()
    expect(asked).toHaveLength(1)
    // Also when the one before is still being closed.
    show(false)
    show(true)
    await settled()
    show(true)
    await settled()
    expect(asked).toHaveLength(2)
  })

  it('stays closed once closed', async () => {
    await open()
    asked[0].answer(503)
    await settled()
    const wasTold = changed
    stream!.close()
    expect(changed).toBeUndefined()
    shown = true
    wasTold?.()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(asked).toHaveLength(1)
  })
})
