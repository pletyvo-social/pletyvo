import { platform } from '@pletyvo/api-client/platform'
import { openStream, type SseEvent } from '@pletyvo/api-client/stream'
import { useEffect } from 'react'
import { emitMessageEvent, parseMessageEvent } from './messages/events'
import { refreshUnreadMessages } from './messages/unread'
import { dismissedElsewhere, notificationsChanged, readElsewhere, refreshCount } from './notifications'

/*
 * Live notifications: what the server's stream says goes to the bell, the
 * badges and the conversations. While there's no stream, the count and the
 * bell's lines are asked for once a minute.
 */

/** How often the count and the bell's lines are asked for while there's no stream and the tab is in view. */
const POLL_MS = 60_000

/**
 * Keeps the bell live while the app is open: a stream while the tab is in
 * view, the count asked for when the tab comes back, and the count and the
 * bell's lines once a minute while there's no stream.
 */
export function useLiveNotifications(): void {
  useEffect(startLiveNotifications, [])
}

/** What `useLiveNotifications` does, outside React; the returned function stops it. */
export function startLiveNotifications(): () => void {
  const { visible } = platform()

  function refreshBadges() {
    void refreshCount()
    void refreshUnreadMessages()
  }

  // Before the stream, which watches the tab too: the badges are asked for first.
  const unwatch = visible.onChange(() => {
    if (visible.now()) refreshBadges()
  })
  refreshBadges()
  const stream = openStream({ opened: catchUp, heard })

  // The lines too, not only the count: a bell left open would keep old ones as the count grows.
  const poll = setInterval(() => {
    if (visible.now() && !stream.connected()) {
      void notificationsChanged()
      // The conversations and the chat on screen are read again, the
      // message badges with them: nothing else says what came.
      emitMessageEvent({ event: 'resync' })
    }
  }, POLL_MS)

  return () => {
    clearInterval(poll)
    unwatch()
    stream.close()
  }
}

/**
 * What came or went while there was no stream: the count, and the bell's
 * lines if it holds them, and the conversations shown.
 */
function catchUp() {
  void notificationsChanged()
  emitMessageEvent({ event: 'resync' })
  void refreshUnreadMessages()
}

function heard({ event, data }: SseEvent) {
  if (event === 'notification' || event === 'removed') void notificationsChanged()
  else if (event === 'read') void readElsewhere(JSON.parse(data) as { id?: string; upTo?: string })
  else if (event === 'dismissed') void dismissedElsewhere((JSON.parse(data) as { id: string }).id)
  else {
    const message = parseMessageEvent(event, data)
    if (message) emitMessageEvent(message)
  }
}
