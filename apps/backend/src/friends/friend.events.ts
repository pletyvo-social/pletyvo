/**
 * Emitted (`@nestjs/event-emitter`) once a change to a friend request is
 * committed, for whatever acts on it later: notifications tell the people.
 */
export const FRIEND_EVENTS = {
  requested: 'friend.requested',
  accepted: 'friend.accepted',
  declined: 'friend.declined',
  withdrawn: 'friend.withdrawn',
} as const;

export interface FriendEvent {
  /** The request: the pending follow's id. */
  requestId: string;
  /** Who asked. */
  fromActorId: string;
  /** Whom they asked. */
  toActorId: string;
}
