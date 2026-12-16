import { useEffect } from 'react'
import { refreshSession } from './api'
import { emitMessageEvent, parseMessageEvent } from './messages/events'
import { refreshUnreadMessages } from './messages/unread'
import { dismissedElsewhere, notificationsChanged, readElsewhere, refreshCount } from './notifications'
import { accessToken } from './session'

/*
 * Live notifications: `GET /api/v1/notifications/stream`, Server-Sent Events
 * read with fetch, since EventSource can't send the token in a header (and
 * a token in the address would land in proxies' logs). The server ends the
 * stream when the token expires; the next one goes with a fresh token. While
 * there's no stream, the count and the bell's lines are asked for once a minute.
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

/** How often the count and the bell's lines are asked for while there's no stream and the tab is in view. */
const POLL_MS = 60_000

/**
 * Keeps the bell live while the app is open: a stream while the tab is in
 * view (closed when it's hidden, so background tabs hold no connection),
 * the count asked for when the tab comes back, and the count and the bell's
 * lines once a minute while there's no stream.
 */
export function useLiveNotifications(): void {
  useEffect(startLiveNotifications, [])
}

/** What `useLiveNotifications` does, outside React; the returned function stops it. */
export function startLiveNotifications(): () => void {
  let stopped = false
  let connected = false
  let attempt = 0
  let abort: AbortController | null = null
  let retry: ReturnType<typeof setTimeout> | undefined

  const visible = () => document.visibilityState === 'visible'

  async function connect() {
    clearTimeout(retry)
    if (stopped || abort || !visible()) return
    const controller = new AbortController()
    abort = controller
    let failed = false
    let opened = 0
    try {
      const token = accessToken() ?? (await refreshSession())
      if (!token) return // Signed out: RequireSession takes over.
      const res = await fetch('/api/v1/notifications/stream', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
        credentials: 'same-origin',
        signal: controller.signal,
      })
      if (res.status === 401) await refreshSession()
      if (!res.ok || !res.body) throw new Error(`The stream answered ${res.status}`)
      connected = true
      opened = Date.now()
      // What came or went while there was no stream: the count, and the
      // bell's lines if it holds them, and the conversations shown.
      void notificationsChanged()
      emitMessageEvent({ event: 'resync' })
      void refreshUnreadMessages()
      await read(res.body)
    } catch {
      if (controller.signal.aborted) return
      failed = true
    } finally {
      connected = false
      if (abort === controller) abort = null
    }
    // Ended by the server (the token expired) or failed: again, after a while if it failed.
    attempt = nextAttempt(attempt, { failed, livedMs: opened ? Date.now() - opened : 0 })
    if (!stopped && visible()) retry = setTimeout(() => void connect(), attempt === 0 ? 0 : retryDelay(attempt - 1))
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
      for (const { event, data } of events) {
        if (event === 'notification' || event === 'removed') void notificationsChanged()
        else if (event === 'read') void readElsewhere(JSON.parse(data) as { id?: string; upTo?: string })
        else if (event === 'dismissed') void dismissedElsewhere((JSON.parse(data) as { id: string }).id)
        else {
          const message = parseMessageEvent(event, data)
          if (message) emitMessageEvent(message)
        }
      }
    }
  }

  function disconnect() {
    clearTimeout(retry)
    abort?.abort()
    abort = null
    connected = false
  }

  function onVisibility() {
    if (visible()) {
      void refreshCount()
      void refreshUnreadMessages()
      void connect()
    } else {
      disconnect()
    }
  }

  // The lines too, not only the count: a bell left open would keep old ones as the count grows.
  const poll = setInterval(() => {
    if (visible() && !connected) {
      void notificationsChanged()
      // The conversations and the chat on screen are read again, the
      // message badges with them: nothing else says what came.
      emitMessageEvent({ event: 'resync' })
    }
  }, POLL_MS)
  document.addEventListener('visibilitychange', onVisibility)
  void refreshCount()
  void refreshUnreadMessages()
  void connect()

  return () => {
    stopped = true
    clearInterval(poll)
    document.removeEventListener('visibilitychange', onVisibility)
    disconnect()
  }
}
