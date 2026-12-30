/*
 * What the live stream (`/notifications/stream`, @pletyvo/api-client/stream)
 * says about the person's encrypted conversations: ids only. Whoever shows
 * a conversation listens here and asks the API for what an event points at.
 */

export type MessageEvent =
  | { event: 'message'; conversationId: string; messageId: string }
  | { event: 'message_deleted'; conversationId: string; messageId: string }
  /** Someone reacted to a message, or took a reaction back: its reactions are read again. */
  | { event: 'message_reaction'; conversationId: string; messageId: string }
  | { event: 'chat_key'; conversationId: string; keyId: string }
  | { event: 'group_chat'; conversationId: string }
  | { event: 'chat_request'; conversationId: string }
  | { event: 'chat_accepted'; conversationId: string }
  | { event: 'messages_read'; conversationId: string; upTo: string }
  /** The stream came back after a while, or a push came: anything may have changed. */
  | { event: 'resync' }

const NAMES = new Set([
  'group_chat',
  'message',
  'message_deleted',
  'message_reaction',
  'chat_key',
  'chat_request',
  'chat_accepted',
  'messages_read',
])

const listeners = new Set<(event: MessageEvent) => void>()

/** Whether a stream event of this name is about messages. */
export function isMessageEvent(name: string): boolean {
  return NAMES.has(name)
}

/** Reads a stream event about messages; null for one that isn't, or that doesn't parse. */
export function parseMessageEvent(name: string, data: string): MessageEvent | null {
  if (!NAMES.has(name)) return null
  try {
    const value = JSON.parse(data) as Record<string, unknown>
    if (typeof value.conversationId !== 'string') return null
    return { ...value, event: name } as MessageEvent
  } catch {
    return null
  }
}

export function emitMessageEvent(event: MessageEvent): void {
  for (const listener of listeners) listener(event)
}

export function onMessageEvent(listener: (event: MessageEvent) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
