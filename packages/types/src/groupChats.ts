import type { GroupDepartureJson, GroupInviteJson, GroupKeyEnvelopeJson, GroupKeyWrapJson } from '@pletyvo/e2ee'
import type { ActorSummary } from './actors'
import type { KeyRecordView, MessageReactionList, MessageRow } from './messages'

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
