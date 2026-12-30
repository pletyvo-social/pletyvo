import type { AccountRecordJson, ChatKeyEnvelopeJson } from '@pletyvo/e2ee'
import type { ActorSummary } from './actors'

/** `E2eeOwnAccount`: `record` and `recovery` are null before setup. */
export type OwnAccount = {
  actor: string
  record: AccountRecordJson | null
  recovery: { salt: string; bundle: string } | null
}

export type TrustMarkJson = { keyVersion: number; mark: string }

/** `E2eeKeyRecord`: someone's current record, and this person's marks about them. */
export type KeyRecordView = { record: AccountRecordJson; marks: TrustMarkJson[] }

export type ConversationState = 'accepted' | 'request_received' | 'request_sent' | 'declined'

/** `Conversation`. */
export type Conversation = {
  id: string
  with: ActorSummary
  state: ConversationState
  blockedByMe: boolean
  lastMessageId: string | null
  lastMessageAt: string | null
  unreadCount: number
  /** How long the server keeps new messages of the chat: `0` (kept), `<n>m` or `<n>d`. */
  messageRetention: string
  createdAt: string
}

/** `MessageAttachment`: `id` is what to ask this server for, `ref` what the payload names. */
export type MessageAttachment = { id: string; ref: string; size: number }

/** `MessageReaction`: one person's reaction to a message, still encrypted. */
export type MessageReactionView = {
  /** Who reacted: part of what the ciphertext is bound to. */
  actorUri: string
  mine: boolean
  /** The chat key it is under: the one in use when it was given, not necessarily the message's. */
  keyId: string
  ciphertext: string
  publishedAt: string
}

/** `MessageReactionList`: oldest first, one per person. */
export type MessageReactionList = { items: MessageReactionView[] }

/** `Message`: a row, still encrypted. */
export type MessageRow = {
  id: string
  conversationId: string
  senderUri: string
  mine: boolean
  clientId: string
  keyId: string
  ciphertext: string | null
  attachments: MessageAttachment[]
  createdAt: string
  deletedAt: string | null
  /** When the server deletes it for good; null when it is kept. */
  expiresAt: string | null
  /** On a change of the chat's retention, the value it set; null on any other message. */
  retention: string | null
  /** Reactions to it, oldest first. */
  reactions: MessageReactionView[]
}

export type MessagePage = { items: MessageRow[]; hasMore: boolean }

/** `ChatKeyList`. */
export type ChatKeyList = {
  items: { envelope: ChatKeyEnvelopeJson; creatorRecord: AccountRecordJson | null }[]
  marks: TrustMarkJson[]
  missingKeyIds: string[]
}

/** Of `messages`, `groups` are in group chats. `invitations`: to group chats, not answered yet. */
export type UnreadMessages = { messages: number; requests: number; groups?: number; invitations?: number }

export type Blocked = { actor: ActorSummary; createdAt: string }

export type SendBody = {
  clientId: string
  keyId: string
  ciphertext: string
  attachmentIds: string[]
  /** For a change of the chat's retention: the value its ciphertext names too. */
  retention?: string
}
