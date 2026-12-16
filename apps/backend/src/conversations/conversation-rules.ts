import { REQUEST_MESSAGE_LIMIT } from './conversation-options.js';
import type { Conversation } from './conversation.entity.js';

// Who may write to whom, as plain functions over what is stored: anyone to
// anyone, unless blocked or not accepted. A first message from someone who
// is not a friend is a request; nobody is told of a block or a decline.

/**
 * What a conversation is to one of its two people:
 * - `accepted`: both write freely;
 * - `request_received`: the other person wrote first, and waits;
 * - `request_sent`: this person wrote first. Also after a decline: they
 *   are not told;
 * - `declined`: this person turned the other's request down.
 */
export type ConversationState =
  'accepted' | 'request_received' | 'request_sent' | 'declined';

export function stateFor(
  conversation: Pick<
    Conversation,
    'acceptedAt' | 'declinedAt' | 'openedByActorId'
  >,
  viewerActorId: string,
): ConversationState {
  if (conversation.acceptedAt) return 'accepted';
  if (conversation.openedByActorId === viewerActorId) return 'request_sent';
  return conversation.declinedAt ? 'declined' : 'request_received';
}

export type SendDecision =
  | {
      allow: true;
      /** Whether the other person gets it; if not, only its sender ever sees it. */
      delivered: boolean;
      /** It answers the other person's request: the conversation is accepted. */
      accepts: boolean;
      /** The other person is told of a request, once. */
      raisesRequest: boolean;
    }
  | {
      allow: false;
      reason: 'blocked_by_sender' | 'request_limit' | 'request_no_files';
    };

/** Whether a person of this server may send, and what becomes of the message. */
export function sendDecision(input: {
  accepted: boolean;
  declined: boolean;
  /** The sender opened the conversation. */
  senderOpened: boolean;
  senderBlockedOther: boolean;
  otherBlockedSender: boolean;
  /** Messages of the sender's in this conversation, delivered or not. */
  senderMessageCount: number;
  /** Those of them the other person got. */
  senderDeliveredCount: number;
  hasAttachments: boolean;
}): SendDecision {
  if (input.senderBlockedOther)
    return { allow: false, reason: 'blocked_by_sender' };
  const reaches = !input.otherBlockedSender;
  if (input.accepted)
    return {
      allow: true,
      delivered: reaches,
      accepts: false,
      raisesRequest: false,
    };
  // The other person asked: an answer accepts, also after a decline.
  if (!input.senderOpened)
    return {
      allow: true,
      delivered: reaches,
      accepts: true,
      raisesRequest: false,
    };
  // The sender's own request, still waiting as far as they know.
  if (input.senderMessageCount >= REQUEST_MESSAGE_LIMIT)
    return { allow: false, reason: 'request_limit' };
  if (input.hasAttachments) return { allow: false, reason: 'request_no_files' };
  const delivered = reaches && !input.declined;
  return {
    allow: true,
    delivered,
    accepts: false,
    raisesRequest: delivered && input.senderDeliveredCount === 0,
  };
}

export type ReceiveDecision = 'store' | 'store_and_accept' | 'drop';

/**
 * What becomes of a message another server delivers. That server is never
 * told of a `drop`.
 */
export function receiveDecision(input: {
  /** There is a conversation of the two here already. */
  exists: boolean;
  /** It is accepted; without one yet, whether the two are friends. */
  accepted: boolean;
  declined: boolean;
  /** The sender opened it, as they do one that is not here yet. */
  senderOpened: boolean;
  recipientBlockedSender: boolean;
  /** Messages of the sender's stored in it. */
  senderMessageCount: number;
  hasAttachments: boolean;
}): ReceiveDecision {
  if (input.recipientBlockedSender) return 'drop';
  if (input.accepted) return 'store';
  // An answer to the request the recipient sent.
  if (input.exists && !input.senderOpened) return 'store_and_accept';
  if (input.declined) return 'drop';
  // A request: up to its cap, and no files.
  if (input.senderMessageCount >= REQUEST_MESSAGE_LIMIT || input.hasAttachments)
    return 'drop';
  return 'store';
}
