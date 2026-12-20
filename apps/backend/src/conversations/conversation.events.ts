/**
 * Emitted (`@nestjs/event-emitter`) once a change to a conversation is
 * committed, one event per person of this server to tell (`actorId`):
 * their open tabs hear of it, and a push goes out for some
 * (src/notifications). Ids only. Nobody is told of a message that was not
 * delivered to them.
 */
export const MESSAGE_EVENTS = {
  created: 'message.created',
  deleted: 'message.deleted',
  /** Someone reacted to a message, changed or took back their reaction. */
  reacted: 'message.reacted',
  keyAdded: 'conversation.key_added',
  /** A request reached the person it is for: with its first message, once. */
  requested: 'conversation.requested',
  accepted: 'conversation.accepted',
  /** The person read up to a message, on one of their devices. */
  read: 'conversation.read',
} as const;

interface ConversationEvent {
  conversationId: string;
  /** Whom to tell: a person of this server. */
  actorId: string;
}

export interface MessageCreatedEvent extends ConversationEvent {
  messageId: string;
  /** Who wrote it; `actorId` themselves for their other tabs. */
  senderActorId: string;
  /** Whether the conversation is accepted (a waiting request is not). */
  accepted: boolean;
}

export interface MessageDeletedEvent extends ConversationEvent {
  messageId: string;
}

export interface MessageReactedEvent extends ConversationEvent {
  messageId: string;
}

export interface ChatKeyAddedEvent extends ConversationEvent {
  keyId: string;
}

export interface ConversationRequestedEvent extends ConversationEvent {
  /** The request's first message. */
  messageId: string;
  senderActorId: string;
}

export type ConversationAcceptedEvent = ConversationEvent;

export interface ConversationReadEvent extends ConversationEvent {
  /** The last message read. */
  upTo: string;
}

/** What each event carries, by name. */
export interface MessageEvents {
  [MESSAGE_EVENTS.created]: MessageCreatedEvent;
  [MESSAGE_EVENTS.deleted]: MessageDeletedEvent;
  [MESSAGE_EVENTS.reacted]: MessageReactedEvent;
  [MESSAGE_EVENTS.keyAdded]: ChatKeyAddedEvent;
  [MESSAGE_EVENTS.requested]: ConversationRequestedEvent;
  [MESSAGE_EVENTS.accepted]: ConversationAcceptedEvent;
  [MESSAGE_EVENTS.read]: ConversationReadEvent;
}
