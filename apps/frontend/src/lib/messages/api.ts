import type { AccountRecordJson, ChatKeyEnvelopeJson } from '@pletyvo/e2ee'
import type { Packs } from '../stickers'
import { api } from '../api'
import { pageOf } from '../usePaged'
import type { ActorSummary, Page } from '../views'

/*
 * Encrypted messages: `/api/v1/e2ee/*`, `/conversations/*` and `/blocks/*`
 * (apps/backend/src/messages, contract in apps/backend/docs/openapi.yaml).
 * Bytes travel as base64url. Only ciphertext, public keys, envelopes and
 * marks go through here: never a root secret, a recovery key, a chat key, a
 * file key or plain text.
 */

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

const person = (handle: string) => encodeURIComponent(handle)

export const ownAccount = () => api<OwnAccount>('/e2ee/account')

export const putAccount = (body: {
  record: AccountRecordJson
  recovery: { salt: string; bundle: string }
  replacesKeyVersion: number | null
}) => api<unknown>('/e2ee/account', { method: 'PUT', body })

export const putRecovery = (body: { keyVersion: number; salt: string; bundle: string }) =>
  api<void>('/e2ee/account/recovery', { method: 'PUT', body })

export const keyRecordOf = (handle: string) => api<KeyRecordView>(`/e2ee/keys/${person(handle)}`)

export const putTrustMark = (handle: string, body: TrustMarkJson) =>
  api<void>(`/e2ee/trust/${person(handle)}`, { method: 'PUT', body })

export const listConversations = (list: 'chats' | 'requests', limit: number, cursor?: string) =>
  api<Page<Conversation>>(pageOf(`/conversations?list=${list}`, limit, cursor))

export const conversationById = (id: string) => api<Conversation>(`/conversations/${id}`)

/** The conversation with someone, new or not. */
export const openConversation = (handle: string) => api<Conversation>('/conversations', { method: 'POST', body: { handle } })

export const acceptConversation = (id: string) => api<Conversation>(`/conversations/${id}/accept`, { method: 'POST' })

export const declineConversation = (id: string) => api<void>(`/conversations/${id}/decline`, { method: 'POST' })

export function messagesOf(id: string, query: { before?: string; after?: string; limit?: number } = {}) {
  const params = new URLSearchParams()
  if (query.before) params.set('before', query.before)
  if (query.after) params.set('after', query.after)
  if (query.limit) params.set('limit', String(query.limit))
  const search = params.toString()
  return api<MessagePage>(`/conversations/${id}/messages${search ? `?${search}` : ''}`)
}

export const chatKeysOf = (id: string) => api<ChatKeyList>(`/conversations/${id}/keys`)

export const postChatKey = (id: string, envelope: ChatKeyEnvelopeJson) =>
  api<unknown>(`/conversations/${id}/keys`, { method: 'POST', body: { envelope } })

// Refresh the full picker without telling the server which sticker was chosen.
export async function availableStickerIds() {
  const { packs } = await api<Packs>('/stickers/picker')
  return new Set(packs.filter((pack) => pack.available).flatMap((pack) => pack.stickers.map((item) => item.id)))
}

export const postMessage = (id: string, body: SendBody) =>
  api<MessageRow>(`/conversations/${id}/messages`, { method: 'POST', body })

export const deleteMessage = (id: string, messageId: string) =>
  api<void>(`/conversations/${id}/messages/${messageId}`, { method: 'DELETE' })

/** Where the API has a conversation with one person: its files are under it. */
export const conversationPath = (id: string) => `/conversations/${id}`

/** Reacts to a message with an emoji sealed on the device: its reactions now. */
export const reactToMessage = (id: string, messageId: string, body: { keyId: string; ciphertext: string }) =>
  api<MessageReactionList>(`/conversations/${id}/messages/${messageId}/reaction`, { method: 'PUT', body })

export const unreactToMessage = (id: string, messageId: string) =>
  api<MessageReactionList>(`/conversations/${id}/messages/${messageId}/reaction`, { method: 'DELETE' })

export const messageReactions = (id: string, messageId: string) =>
  api<MessageReactionList>(`/conversations/${id}/messages/${messageId}/reactions`)

export const markRead = (id: string, upTo: string) => api<void>(`/conversations/${id}/read`, { method: 'POST', body: { upTo } })

export const unreadMessages = () => api<UnreadMessages>('/conversations/unread-count')

export const attachmentLink = (chatPath: string, attachmentId: string) =>
  api<{ url: string; size: number }>(`${chatPath}/attachments/${attachmentId}`)

export const listBlocks = (limit: number, cursor?: string) => api<Page<Blocked>>(pageOf('/blocks', limit, cursor))

export const block = (handle: string) => api<void>(`/blocks/${person(handle)}`, { method: 'PUT' })

export const unblock = (handle: string) => api<void>(`/blocks/${person(handle)}`, { method: 'DELETE' })
