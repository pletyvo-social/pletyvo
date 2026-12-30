import { api } from '@pletyvo/api-client/api'
import type { AccountRecordJson, GroupDepartureJson, GroupInviteJson } from '@pletyvo/e2ee'
import type {
  GroupChat,
  GroupChatDetails,
  GroupKeyBody,
  GroupKeyItem,
  GroupMessagePage,
  GroupMessageRow,
  GroupProfileView,
  GroupReactionList,
  TrustMarkJson,
} from '@pletyvo/types'

/*
 * Group chats: `/api/v1/group-chats/*` (apps/backend/src/group-chats). As
 * in ./api.ts, nothing goes through here that the server could read.
 */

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
