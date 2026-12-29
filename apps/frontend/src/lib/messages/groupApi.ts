import type {
  AccountRecordJson,
  GroupDepartureJson,
  GroupInviteJson,
  GroupKeyEnvelopeJson,
  GroupKeyWrapJson,
} from '@pletyvo/e2ee'
import { api } from '../api'
import type { ActorSummary } from '../views'
import type { KeyRecordView, MessageReactionList, MessageRow, TrustMarkJson } from './api'

/*
 * Group chats: `/api/v1/group-chats/*` (apps/backend/src/group-chats). As
 * in ./api.ts, nothing goes through here that the server could read.
 */

/** `GroupChat`, as this person sees it. */
export type GroupChat = {
  id: string
  /** What everything signed in the group names. */
  groupId: string
  owner: ActorSummary
  state: 'invited' | 'member'
  muted: boolean
  unreadCount: number
  /** The number of the list of members: one more with every change. */
  roster: number
  memberCount: number
  messageRetention: string
  /** The newest message or line this person sees in it; null while they are only invited. */
  lastMessageId: string | null
  lastMessageAt: string
  /** The number of the owner's latest name and picture. */
  profileNumber: number
  /** The latest one this person has a chat key for. */
  profile: { keyId: string; number: number } | null
  /** Their invitation, while `profile` is null. */
  /** `fromFriend`: whether the owner is a friend of this person. */
  invite: { invite: GroupInviteJson; profile: string; fromFriend: boolean } | null
}

export type GroupMember = {
  actor: ActorSummary
  state: 'invited' | 'member'
  keyVersion: number
  /** The owner's signed word for them; null for the owner. */
  invite: GroupInviteJson | null
}

export type GroupChatDetails = { chat: GroupChat; members: GroupMember[] }

export type GroupKeyBody = { envelope: GroupKeyEnvelopeJson; wraps: GroupKeyWrapJson[] }
export type GroupKeyItem = { envelope: GroupKeyEnvelopeJson; wrap: GroupKeyWrapJson }

export type GroupProfileView = { number: number; ciphertext: string; key: GroupKeyItem; records: KeyRecordView[] }

/** A line about the group, among its messages: what the sender did. */
export type GroupEvent = {
  kind: 'created' | 'joined' | 'left' | 'removed' | 'renamed' | 'new_keys'
  /** Whom the owner removed. */
  subjectUri: string | null
  proof: GroupDepartureJson | null
}

/** `GroupMessage`: a message, still encrypted, or a line about the group. */
export type GroupMessageRow = Omit<MessageRow, 'clientId' | 'keyId'> & {
  clientId: string | null
  keyId: string | null
  event: GroupEvent | null
}

export type GroupMessagePage = { items: GroupMessageRow[]; hasMore: boolean; people: ActorSummary[] }

/** `GroupReactionList`: `people` are who reacted, also those who have left. */
export type GroupReactionList = MessageReactionList & { people: ActorSummary[] }

/** Someone's keys, by the version a message, a chat key or the list names. */
export type KeyVersionOf = { actor: string; keyVersion: number }

/** Where the API has a group chat: its files are under it. */
export const groupPath = (id: string) => `/group-chats/${id}`
const at = (id: string, rest = '') => groupPath(id) + rest

export const listGroupChats = () => api<{ items: GroupChat[] }>('/group-chats')

export const groupChatById = (id: string) => api<GroupChatDetails>(at(id))

export const createGroupChat = (body: { groupId: string; key: GroupKeyBody; profile: string }) =>
  api<GroupChat>('/group-chats', { method: 'POST', body })

export const deleteGroupChat = (id: string) => api<void>(at(id), { method: 'DELETE' })

export const inviteToGroup = (id: string, body: { username: string; invite: GroupInviteJson; profile: string }) =>
  api<void>(at(id, '/invitations'), { method: 'POST', body })

export const renewGroupInvites = (id: string, items: GroupInviteJson[]) =>
  api<void>(at(id, '/invitations'), { method: 'PUT', body: { items } })

export const joinGroupChat = (id: string) => api<GroupChat>(at(id, '/join'), { method: 'POST' })

/** Someone goes, or with no `memberId` this person: a member by a signed word, an invited one by none. */
export const departFromGroup = (id: string, body: { memberId: string | null; proof: GroupDepartureJson | null }) =>
  api<void>(at(id, '/departures'), { method: 'POST', body })

export const setGroupMuted = (id: string, muted: boolean) =>
  api<void>(at(id, '/notifications'), { method: 'PUT', body: { muted } })

/** The chat keys `ids`, 50 at most, or without them those for the members there are now. */
export const groupKeysOf = (id: string, ids?: string[]) =>
  api<{ items: GroupKeyItem[] }>(at(id, `/keys${ids ? `?ids=${ids.join(',')}` : ''}`))

export const postGroupKey = (id: string, body: GroupKeyBody) => api<void>(at(id, '/keys'), { method: 'POST', body })

export const groupProfileOf = (id: string) => api<GroupProfileView>(at(id, '/profile'))

export const putGroupProfile = (id: string, body: { keyId: string; number: number; renames: boolean; ciphertext: string }) =>
  api<void>(at(id, '/profile'), { method: 'PUT', body })

/** Key records of up to 100 people of the chat, with this person's marks about each. */
export const groupRecordsOf = (id: string, of: KeyVersionOf[]) =>
  api<{ items: { record: AccountRecordJson; marks: TrustMarkJson[] }[] }>(at(id, '/records'), { method: 'POST', body: { of } })

export const putGroupTrust = (id: string, items: (TrustMarkJson & { actor: string })[]) =>
  api<void>(at(id, '/trust'), { method: 'PUT', body: { items } })

export function groupMessagesOf(id: string, query: { before?: string; after?: string; limit?: number } = {}) {
  const params = new URLSearchParams()
  if (query.before) params.set('before', query.before)
  if (query.after) params.set('after', query.after)
  if (query.limit) params.set('limit', String(query.limit))
  const search = params.toString()
  return api<GroupMessagePage>(at(id, `/messages${search ? `?${search}` : ''}`))
}

export const postGroupMessage = (id: string, body: { clientId: string; keyId: string; ciphertext: string; attachmentIds: string[] }) =>
  api<GroupMessageRow>(at(id, '/messages'), { method: 'POST', body })

/** The sender deletes a message, for everyone. */
export const deleteGroupMessage = (id: string, messageId: string) => api<void>(at(id, `/messages/${messageId}`), { method: 'DELETE' })

/** Reacts to a message with an emoji signed and sealed on the device: its reactions now. */
export const reactToGroupMessage = (id: string, messageId: string, body: { keyId: string; ciphertext: string }) =>
  api<GroupReactionList>(at(id, `/messages/${messageId}/reaction`), { method: 'PUT', body })

export const unreactToGroupMessage = (id: string, messageId: string) =>
  api<GroupReactionList>(at(id, `/messages/${messageId}/reaction`), { method: 'DELETE' })

export const groupMessageReactions = (id: string, messageId: string) => api<GroupReactionList>(at(id, `/messages/${messageId}/reactions`))

export const markGroupRead = (id: string, upTo: string) => api<void>(at(id, '/read'), { method: 'POST', body: { upTo } })
