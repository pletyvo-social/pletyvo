import { useSyncExternalStore } from 'react'
import { onSignedOut } from '../session'
import { type UnreadMessages, unreadMessages } from './api'
import { onMessageEvent } from './events'

/*
 * The badges of messages: unread messages in chats and in groups, and
 * requests and invitations that wait for an answer. Each has its tab; the
 * menu's badge is all of them together.
 * Asked for on start, after each live event about messages, and when the
 * tab comes back.
 */

const COUNTED = ['messages', 'requests', 'groups', 'invitations'] as const

let counts: UnreadMessages | null = null
let asked = 0
const listeners = new Set<() => void>()

function publish(next: UnreadMessages | null) {
  counts = next
  for (const listener of listeners) listener()
}

onSignedOut(() => {
  asked++
  publish(null)
})

/** Asks the server again. A failure keeps the last counts. */
export async function refreshUnreadMessages(): Promise<void> {
  const mine = ++asked
  try {
    const next = await unreadMessages()
    if (mine === asked && !(counts && COUNTED.every((name) => next[name] === counts![name]))) publish(next)
  } catch {
    // Offline, signed out, or no messages here: the next event tries again.
  }
}

onMessageEvent((event) => {
  // A message taken back counts no more, if it was unread. A reaction counts as nothing.
  if (event.event !== 'chat_key' && event.event !== 'message_reaction') void refreshUnreadMessages()
})

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const unreadNow = () => counts

/** The counts, null until the first answer. */
export function useUnreadMessages(): UnreadMessages | null {
  return useSyncExternalStore(subscribe, unreadNow, unreadNow)
}
