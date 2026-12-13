/**
 * Emitted (`@nestjs/event-emitter`) once a change to a friend request is
 * committed, for whatever acts on it later in this process: notifications
 * tell the people. When one of them is on another server, a local person's
 * change is also recorded in the outbox with it, under the same name, for
 * federation to tell that server (src/federation/federation-outbox.ts).
 */
export const FRIEND_EVENTS = {
  requested: 'friend.requested',
  /** The request is accepted, and the two are friends (FriendAcceptedEvent). */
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
   * came from another server: what an answer to it names. Null between
   * people of this server.
   */
  followUri: string | null;
}

/**
 * `FRIEND_EVENTS.accepted`: `toActorId` accepted the request, and follows
 * `fromActorId` back. With both Follow activities' ids, what acts on it
 * later tells the friendship it made from one made after it.
 */
export interface FriendAcceptedEvent extends FriendEvent {
  /**
   * The id of the Follow activity of the follow back, when it went to or
   * came from another server. Null between people of this server.
   */
  followBackUri: string | null;
}

/** What each change to a friend request emits, by event name. */
export interface FriendRequestEvents {
  [FRIEND_EVENTS.requested]: FriendEvent;
  [FRIEND_EVENTS.accepted]: FriendAcceptedEvent;
  [FRIEND_EVENTS.declined]: FriendEvent;
  [FRIEND_EVENTS.withdrawn]: FriendEvent;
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
