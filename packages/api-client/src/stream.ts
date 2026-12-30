import { refreshSession } from './api'
import { credentials, platform } from './platform'
import { accessToken } from './session'

/*
 * The live stream: `GET /api/v1/notifications/stream`, Server-Sent Events
 * read with fetch, since EventSource can't send the token in a header (and
 * a token in the address would land in proxies' logs). The server ends the
 * stream when the token expires; the next one goes with a fresh token.
 */

export type SseEvent = { event: string; data: string }

/** The whole events in `text`, and what's left of an unfinished one. Comments are skipped. */
export function parseSse(text: string): { events: SseEvent[]; rest: string } {
  const blocks = text.replace(/\r\n/g, '\n').split('\n\n')
  const rest = blocks.pop() ?? ''
  const events: SseEvent[] = []
  for (const block of blocks) {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    if (data.length > 0) events.push({ event, data: data.join('\n') })
  }
  return { events, rest }
}

/** How long to wait before the `attempt`th reconnection after a failure. */
export function retryDelay(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 60_000)
}

/** A stream shorter than this, ended by the server, counts as a failure: no tight reconnect loop. */
const SHORT_MS = 10_000

/** The failures in a row after a stream ended (`failed`: it never opened, or broke). */
export function nextAttempt(attempt: number, { failed, livedMs }: { failed: boolean; livedMs: number }): number {
  return failed || livedMs < SHORT_MS ? attempt + 1 : 0
}

export type Stream = {
  /** Whether events come now. */
  connected: () => boolean
  close: () => void
}

/**
 * Keeps the stream open while the app is in view (closed when it's hidden,
 * so background tabs hold no connection), and opens it again after it ended
 * or broke. `opened` is called each time it opens: what came while there
 * was none has to be asked for. `heard` gets the events as they come.
 */
export function openStream({ opened, heard }: { opened: () => void; heard: (event: SseEvent) => void }): Stream {
  let closed = false
  let connected = false
  let attempt = 0
  let abort: AbortController | null = null
  let retry: ReturnType<typeof setTimeout> | undefined

  const { server, visible } = platform()

  async function connect() {
    clearTimeout(retry)
    if (closed || abort || !visible.now()) return
    const controller = new AbortController()
    abort = controller
    let failed = false
    let since = 0
    try {
      const token = accessToken() ?? (await refreshSession())
      if (!token) return // Signed out: the app shows the sign-in instead.
      const res = await fetch(`${server()}/api/v1/notifications/stream`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
        credentials: credentials(),
        signal: controller.signal,
      })
      if (res.status === 401) await refreshSession()
      if (!res.ok || !res.body) throw new Error(`The stream answered ${res.status}`)
      connected = true
      since = Date.now()
      opened()
      await read(res.body)
    } catch {
      if (controller.signal.aborted) return
      failed = true
    } finally {
      connected = false
      if (abort === controller) abort = null
    }
    // Ended by the server (the token expired) or failed: again, after a while if it failed.
    attempt = nextAttempt(attempt, { failed, livedMs: since ? Date.now() - since : 0 })
    if (!closed && visible.now()) retry = setTimeout(() => void connect(), attempt === 0 ? 0 : retryDelay(attempt - 1))
  }

  async function read(body: ReadableStream<Uint8Array>) {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      const { events, rest } = parseSse(buffer + decoder.decode(value, { stream: true }))
      buffer = rest
      for (const event of events) heard(event)
    }
  }

  function disconnect() {
    clearTimeout(retry)
    abort?.abort()
    abort = null
    connected = false
  }

  const unwatch = visible.onChange(() => (visible.now() ? void connect() : disconnect()))
  void connect()

  return {
    connected: () => connected,
    close: () => {
      closed = true
      unwatch()
      disconnect()
    },
  }
}
