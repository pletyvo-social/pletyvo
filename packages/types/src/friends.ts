import type { ActorSummary } from './actors'

/**
 * Where the viewer and another person stand: `requested` when the viewer
 * asked, `incoming` when the other person did.
 */
export type Friendship = 'none' | 'friends' | 'requested' | 'incoming'

/** `Friend`: someone in the user's friends or requests. */
export type FriendView = {
  actor: ActorSummary
  friendship: Friendship
  since: string
  /** Friends the user and this person have in common. */
  mutualFriends: number
  /** The words sent with a request still waiting; null otherwise. */
  message: string | null
}

/** `FriendLookup`: someone found by address, before asking them. */
export type FriendLookup = Omit<FriendView, 'since'> & { since: string | null; summary: string | null }

/** `FriendSummary`: counts for tabs and menus, and the servers of friends. */
export type FriendSummary = {
  friends: number
  incoming: number
  outgoing: number
  servers: { domain: string; local: boolean; friends: number }[]
}
