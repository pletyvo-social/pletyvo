/**
 * Emitted (`@nestjs/event-emitter`) once a change to a friend request is
 * committed, for whatever acts on it later: notifications tell the people,
 * federation tells the other server when one of them is on another.
 */
export const FRIEND_EVENTS = {
  requested: 'friend.requested',
  accepted: 'friend.accepted',
  declined: 'friend.declined',
  withdrawn: 'friend.withdrawn',
  /** A friendship ended (FriendRemovedEvent). */
  removed: 'friend.removed',
} as const;

export interface FriendEvent {
  /** The request: the pending follow's id. */
  requestId: string;
  /** Who asked. */
  fromActorId: string;
  /** Whom they asked. */
  toActorId: string;
  /**
   * The id of the Follow activity that made the request, when it went to or
   * came from another server: what an answer to it names.
   */
  followUri?: string | null;
}

/**
 * `FRIEND_EVENTS.removed`: `actorId` ended their friendship with
 * `otherActorId`. Nobody asked anyone, so it isn't a FriendEvent.
 */
export interface FriendRemovedEvent {
  /** Who ended it. */
  actorId: string;
  otherActorId: string;
  /**
   * The ids of the Follow activities of the two follows that ended, when
   * they went to (`outgoing`, `actorId`'s) or came from (`incoming`) another
   * server.
   */
  outgoingUri: string | null;
  incomingUri: string | null;
}
