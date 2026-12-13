import type { Logger } from '@nestjs/common';
import type { NewOutboxMessage, OnOutboxMessage } from '@nestjs/outbox';
import { newId } from '../common/ids.js';
import {
  FRIEND_EVENTS,
  type FriendRemovedEvent,
  type FriendRequestEvents,
} from '../friends/friend.events.js';
import { type LikeEvent, POST_EVENTS } from '../posts/post.events.js';
import type { Post } from '../posts/post.entity.js';
import { failureKind, logFailure } from './federation-logging.js';

/**
 * What other servers are sent goes through the outbox
 * (src/database/outbox.module.ts): each change here that one must be told
 * of records a message in the transaction that makes the change, so a
 * change is never committed without it, nor a message without its change.
 * Once committed, the relay hands it to its handler, which hands the
 * activities to Fedify's queue (retried there while a server is down), and
 * deletes it only after that worked. A hand-off that fails is tried again
 * (`handOff()`); one the process didn't live to make is made after a
 * restart. So each is sent at least once, rarely twice: a hand-off that
 * worked but wasn't noted as done goes again, with the same activity ids,
 * which other servers drop the second time.
 *
 * A message holds what to send, not the activity: the change's ids, as its
 * event has them, and its own id, which the ids of the Accept, Reject and
 * Undo it sends are made from (`{actor}#accepts/{message id}`), so a
 * message tried again sends the same activities. Its handler builds them
 * when the message's turn comes, from what is stored then: nothing for what
 * ended meanwhile, nothing new from a person other servers can't see any
 * more, and to whom a post is for at that moment.
 *
 * Messages with the same key are handed off one at a time, in the order
 * their transactions committed, whichever instance recorded them:
 *
 * - a pair of actors (`pairKey()`): friendship activities, those of what
 *   the local person did (FriendFederation) and those answering what came
 *   from the other server (FollowActivities) alike;
 * - a post (`postKey()`): its changes, and those of its comments, so a
 *   reply never goes out before the post it replies to;
 * - a person's like of a post or comment (`likeKey()`): a Like before its
 *   Undo.
 *
 * A message is recorded last in its transaction: recording one locks its
 * key until the commit, and nothing waits while holding that lock. One
 * transaction records one message at most.
 *
 * Notifications and other listeners in this process still take the
 * events (`@nestjs/event-emitter`), emitted after the commit.
 */

/** How handlers take messages: every delivery runs them (`inbox: false`). */
export function consumer(name: string): Parameters<typeof OnOutboxMessage>[1] {
  // Duplicates are rare and harmless (same activity ids), so no inbox
  // table to write per message, nor to prune.
  return { consumer: name, inbox: false };
}

/** A local person's change to a friendship with a remote one (FriendFederation). */
export function friendChange<Name extends keyof FriendRequestEvents>(
  name: Name,
  event: FriendRequestEvents[Name],
): NewOutboxMessage<FriendRequestEvents[Name]> {
  return message(name, pairKey(event.fromActorId, event.toActorId), event);
}

/** A local person ended a friendship with a remote one (FriendFederation). */
export function friendRemoved(
  event: FriendRemovedEvent,
): NewOutboxMessage<FriendRemovedEvent> {
  return message(
    FRIEND_EVENTS.removed,
    pairKey(event.actorId, event.otherActorId),
    event,
  );
}

/** The topic of each change to a post, or to a comment (FederationDelivery). */
export const POST_TOPICS = {
  post: {
    created: POST_EVENTS.created,
    edited: POST_EVENTS.edited,
    deleted: POST_EVENTS.deleted,
  },
  comment: {
    created: POST_EVENTS.commented,
    edited: POST_EVENTS.commentEdited,
    deleted: POST_EVENTS.commentDeleted,
  },
} as const;

/**
 * A local post or comment made, edited or deleted (FederationDelivery),
 * keyed by its post: a comment's by the post it is under.
 */
export function postChange(
  post: Pick<Post, 'id' | 'replyToPostId'>,
  change: 'created' | 'edited' | 'deleted',
): NewOutboxMessage<{ postId: string }> {
  const topics = post.replyToPostId ? POST_TOPICS.comment : POST_TOPICS.post;
  return message(topics[change], postKey(post.replyToPostId ?? post.id), {
    postId: post.id,
  });
}

/** A local person's like given or taken back, with its Like's id (LikeFederation). */
export function likeChange(
  change: 'liked' | 'unliked',
  event: LikeEvent & { uri: string },
): NewOutboxMessage<LikeEvent> {
  return message(
    POST_EVENTS[change],
    likeKey(event.actorId, event.postId),
    event,
  );
}

/** Topics of what goes back for a Follow from another server (FollowActivities). */
export const FOLLOW_TOPICS = {
  activity: 'follow.activity',
  turnedDown: 'follow.turned_down',
} as const;

/**
 * What a change made by another server's activity sends back to it, from
 * the local actor `localActorId` to the remote one `remoteActorId`: an
 * Accept or a Reject of the remote's Follow of the local one, or an Undo of
 * the local one's Follow of the remote (RemoteFriendships, and a group's
 * follower, InboxHandlers). `followUri` is that Follow's id.
 */
export interface FollowActivity {
  type: 'Accept' | 'Reject' | 'Undo';
  localActorId: string;
  remoteActorId: string;
  followUri: string;
}

export function followActivity(
  activity: FollowActivity,
): NewOutboxMessage<FollowActivity> {
  return message(
    FOLLOW_TOPICS.activity,
    pairKey(activity.localActorId, activity.remoteActorId),
    activity,
  );
}

/**
 * A Follow of the local person `localActorId` turned down with a Reject,
 * from someone the friends API could never answer (InboxHandlers): nothing
 * of them is stored, so where to send it is kept here.
 */
export interface TurnedDownFollow {
  localActorId: string;
  follower: { uri: string; inboxUrl: string; sharedInboxUrl: string | null };
  followUri: string;
}

export function turnedDownFollow(
  turnedDown: TurnedDownFollow,
): NewOutboxMessage<TurnedDownFollow> {
  // No key: it tells of no change here, so it waits on nothing.
  return message(FOLLOW_TOPICS.turnedDown, null, turnedDown);
}

/** Friendship activities between two actors, either way round. */
export function pairKey(actorId: string, otherActorId: string): string {
  return `pair:${[actorId, otherActorId].sort().join(' ')}`;
}

/** A post's changes and its comments'. */
export function postKey(postId: string): string {
  return `post:${postId}`;
}

/** A person's like of a post or comment. */
export function likeKey(actorId: string, postId: string): string {
  return `like:${actorId} ${postId}`;
}

function message<P>(
  topic: string,
  key: string | null,
  payload: P,
): NewOutboxMessage<P> {
  return { id: newId(), topic, key, payload };
}

/**
 * Runs `send`, which hands a message's activities to Fedify. A failure is
 * logged as logFailure() does, and thrown again, saying what failed and its
 * kind only (HandOffError): the outbox tries the message again later, and
 * logs and keeps (as a dead letter's history) the message of what it
 * catches, which must name nobody on another server.
 */
export async function handOff(
  logger: Logger,
  what: string,
  send: () => Promise<void>,
): Promise<void> {
  try {
    await send();
  } catch (error) {
    logFailure(logger, what, error);
    throw new HandOffError(`${what}: ${failureKind(error)}`);
  }
}

/** A hand-off to Fedify that failed, by what failed and its kind alone. */
export class HandOffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HandOffError';
  }
}
