import type { UnreadMessages } from '@pletyvo/types'
import { type Shared, sharedRead } from '../query/sharedRead'
import { unreadMessages } from './api'
import { onMessageEvent } from './events'

/*
 * The badges of messages: unread messages in chats and in groups, and
 * requests and invitations that wait for an answer. Each has its tab; the
 * menu's badge is all of them together.
 * Asked for on start, after each live event about messages, and when the
 * tab comes back.
 */

const counts = sharedRead('unread messages', () => unreadMessages())

/**
 * Asks the server again. A failure keeps the last counts: offline, signed
 * out, or no messages here, and the next event tries again.
 */
export const refreshUnreadMessages = counts.ask

onMessageEvent((event) => {
  // A message taken back counts no more, if it was unread. A reaction counts as nothing.
  if (event.event !== 'chat_key' && event.event !== 'message_reaction') void refreshUnreadMessages()
})

const known = (read: Shared<UnreadMessages>) => (read.status === 'ready' ? read.data : null)

export const unreadNow = () => known(counts.now())

/** The counts, null until the first answer. */
export function useUnreadMessages(): UnreadMessages | null {
  return known(counts.use())
}
