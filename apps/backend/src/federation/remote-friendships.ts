import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Outbox } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Follow as FollowActivity } from '@fedify/vocab';
import { DataSource, type EntityManager, In } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import { newId } from '../common/ids.js';
import { optionalPlainText } from '../common/plain-text.js';
import { Follow } from '../follows/follow.entity.js';
import { FollowsService } from '../follows/follows.service.js';
import {
  FRIEND_EVENTS,
  type FriendRemovedEvent,
  type FriendRequestEvents,
} from '../friends/friend.events.js';
import { POST_EVENTS, type PostEvent } from '../posts/post.events.js';
import type { FederatedActor } from './federated-actors.service.js';
import {
  followActivity,
  type FollowActivity as FollowActivityMessage,
  friendWall,
} from './federation-outbox.js';
import { forgetPostsForFriends } from './posts-for-friends.js';
import { htmlToPlainText } from './remote-text.js';

/** The words of a request, as a local one's are checked (friend.schemas.ts). */
const MESSAGE_LENGTH = 300;
const messageSchema = optionalPlainText(MESSAGE_LENGTH, { multiline: true });

/**
 * Friendships between local people and people on other servers, as their
 * activities change them. Friends are two people who follow each other,
 * both follows accepted; a Follow of a local person is a friend request,
 * which they answer through the friends API.
 *
 * Each change locks both people's actor rows, then reads their two follows
 * (FollowsService.pair(), as FriendsService does), so activities that
 * cross, or arrive twice, end the same. What a change answers is recorded
 * in the outbox in its transaction (`answer()`), and sent by
 * FollowActivities once committed, after what the pair's earlier changes
 * send (`pairKey()`, shared with FriendFederation). Events are emitted once
 * it is committed. Changes made here emit friend events with the remote
 * person as the side that acted, and record nothing for FriendFederation,
 * so nothing sends them back.
 *
 * A friendship is two accepted follows: when one ends, the other ends too,
 * and the other server is told only when a row was in fact deleted, which
 * ends any back and forth.
 */
@Injectable()
export class RemoteFriendships {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly follows: FollowsService,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    private readonly outbox: Outbox<EntityManager>,
  ) {}

  /**
   * `remote` follows the local person `target` (`follow`, checked and with an
   * id): a friend request, or, when the person asked them first, a
   * friendship, which is answered with an Accept. Already friends, or a
   * follower from before requests, the follow takes the new Follow's id and
   * is answered again; a request sent again only takes its id. Of a
   * person who shows their profile to signed-in people only
   * (`target.hidden`), only an answer to their own request is taken, as
   * the follows are once locked: false, and nothing stored, when there is
   * none (withdrawn meanwhile), else true.
   */
  async followed(
    follow: FollowActivity,
    remote: Actor,
    target: FederatedActor,
  ): Promise<boolean> {
    const local = target.actor;
    const followUri = follow.id!.href;
    const message = messageOf(follow);
    const { accepted, requested, taken } = await this.db.transaction(
      async (manager) => {
        const followed = await this.follow(
          manager,
          local,
          remote,
          followUri,
          message,
          target.hidden,
        );
        // A Follow can come again: each answer is new.
        if (followed.answer)
          await this.answer(manager, 'Accept', local, remote, followUri);
        return followed;
      },
    );
    if (accepted) {
      this.record('federation.friend_accepted', remote, local);
      this.emit(FRIEND_EVENTS.accepted, {
        requestId: accepted.id,
        fromActorId: local.id,
        toActorId: remote.id,
        followUri: accepted.uri,
        followBackUri: followUri,
      });
    }
    if (requested) {
      this.record('federation.friend_requested', remote, local);
      this.emit(FRIEND_EVENTS.requested, {
        requestId: requested,
        fromActorId: remote.id,
        toActorId: local.id,
        followUri,
      });
    }
    this.outbox.notify();
    return taken;
  }

  /**
   * What `remote`'s Follow `followUri` of the local person makes, in the
   * transaction `manager` (`followed()`): whether it is answered with an
   * Accept, and the request it accepts, or the one it makes. Nothing, not
   * taken, when it is `answerOnly` and the person follows or asked nobody
   * there.
   */
  private async follow(
    manager: EntityManager,
    local: Actor,
    remote: Actor,
    followUri: string,
    message: string | null,
    answerOnly: boolean,
  ): Promise<{
    answer: boolean;
    taken: boolean;
    accepted?: Follow;
    requested?: string;
  }> {
    const { mine, theirs } = await this.follows.pair(
      manager,
      local.id,
      remote.id,
    );
    if (answerOnly && !mine) return { answer: false, taken: false };
    if (mine?.status === 'accepted' && theirs?.status === 'accepted') {
      await setUri(manager, theirs, followUri);
      return { answer: true, taken: true };
    }
    if (mine) {
      // The person asked them first: this Follow says yes.
      await this.follows.befriend(manager, local.id, remote.id, {
        mine: mine.uri,
        theirs: followUri,
      });
      await this.outbox.add(
        manager,
        friendWall({ actorId: local.id, friendId: remote.id }),
      );
      return { answer: true, taken: true, accepted: mine };
    }
    if (theirs) {
      await setUri(manager, theirs, followUri);
      // A request still waits for the person; a follow from before
      // requests stays one, answered again (its server lost track).
      return { answer: theirs.status === 'accepted', taken: true };
    }
    const row = manager.create(Follow, {
      id: newId(),
      followerActorId: remote.id,
      followedActorId: local.id,
      status: 'pending',
      uri: followUri,
      message,
    });
    await manager.insert(Follow, row);
    return { answer: false, taken: true, requested: row.id };
  }

  /**
   * The actor `signerUri` names accepts a local person's Follow, by its id.
   * False when that is no follow of theirs by a local person. A request
   * becomes a follow, and a friendship when they follow the person already.
   */
  async accepted(signerUri: string, followUri: string): Promise<boolean> {
    const pair = await this.outgoing(signerUri, followUri);
    if (!pair) return false;
    const { local, remote } = pair;
    const befriended = await this.db.transaction(async (manager) => {
      const { mine, theirs } = await this.follows.pair(
        manager,
        local.id,
        remote.id,
      );
      if (mine?.uri !== followUri || mine.status !== 'pending') return null;
      if (theirs?.status === 'accepted') {
        await this.follows.befriend(manager, local.id, remote.id, {
          mine: mine.uri,
          theirs: theirs.uri,
        });
        await this.outbox.add(
          manager,
          friendWall({ actorId: local.id, friendId: remote.id }),
        );
        return { requestId: mine.id, followBackUri: theirs.uri };
      }
      await manager.update(
        Follow,
        { id: mine.id, status: 'pending' },
        { status: 'accepted' },
      );
      return null;
    });
    if (befriended) {
      this.record('federation.friend_accepted', remote, local);
      this.emit(FRIEND_EVENTS.accepted, {
        requestId: befriended.requestId,
        fromActorId: local.id,
        toActorId: remote.id,
        followUri,
        followBackUri: befriended.followBackUri,
      });
      this.outbox.notify();
    }
    return true;
  }

  /**
   * The actor `signerUri` names rejects a local person's Follow, by its id:
   * turns down their request, or ends the follow. False when that is no
   * follow of theirs by a local person. Friends until then, the friendship
   * ends, and their server is told their own follow is gone too.
   */
  async rejected(signerUri: string, followUri: string): Promise<boolean> {
    const pair = await this.outgoing(signerUri, followUri);
    if (!pair) return false;
    const { local, remote } = pair;
    const { declined, removed, forgotten } = await this.db.transaction(
      async (manager) => {
        const { mine, theirs } = await this.follows.pair(
          manager,
          local.id,
          remote.id,
        );
        if (mine?.uri !== followUri) return {};
        await manager.delete(Follow, { id: mine.id });
        if (mine.status === 'pending') return { declined: mine.id };
        if (theirs?.status !== 'accepted') return {};
        await manager.delete(Follow, { id: theirs.id });
        const forgotten = await forgetPostsForFriends(manager, remote.id);
        // Their server is told their own follow is gone too.
        if (theirs.uri)
          await this.answer(manager, 'Reject', local, remote, theirs.uri);
        return { removed: theirs, forgotten };
      },
    );
    if (declined) {
      this.record('federation.friend_declined', remote, local);
      this.emit(FRIEND_EVENTS.declined, {
        requestId: declined,
        fromActorId: local.id,
        toActorId: remote.id,
        followUri,
      });
    }
    if (removed) {
      this.record('federation.friend_removed', remote, local);
      this.removed(
        {
          actorId: remote.id,
          otherActorId: local.id,
          outgoingUri: removed.uri,
          incomingUri: followUri,
        },
        forgotten,
      );
      this.outbox.notify();
    }
    return true;
  }

  /**
   * `remote` takes back its Follow of the local person `local` (with
   * `followUri`, only the follow that Follow made): a request is withdrawn;
   * a friendship ends, and their server is told the person's follow is gone
   * too.
   */
  async undone(
    remote: Actor,
    local: Actor,
    followUri: string | undefined,
  ): Promise<void> {
    const { withdrawn, unfollowed, removed, forgotten } =
      await this.db.transaction(async (manager) => {
        await this.follows.lock(manager, local.id, remote.id);
        const ended = await this.follows.remove(
          remote.id,
          local.id,
          followUri,
          manager,
        );
        if (!ended) return {};
        if (ended.status === 'pending') return { withdrawn: ended.id };
        const mine = await manager.findOneBy(Follow, {
          followerActorId: local.id,
          followedActorId: remote.id,
        });
        // A follower from before requests, not a friend.
        if (mine?.status !== 'accepted') return { unfollowed: true };
        await manager.delete(Follow, { id: mine.id });
        const forgotten = await forgetPostsForFriends(manager, remote.id);
        // Their server is told the person's follow is gone too.
        if (mine.uri)
          await this.answer(manager, 'Undo', local, remote, mine.uri);
        return { removed: mine, forgotten };
      });
    if (withdrawn) {
      this.record('federation.friend_withdrawn', remote, local);
      this.emit(FRIEND_EVENTS.withdrawn, {
        requestId: withdrawn,
        fromActorId: remote.id,
        toActorId: local.id,
        followUri: followUri ?? null,
      });
    }
    if (unfollowed) this.record('federation.unfollowed', remote, local);
    if (removed) {
      this.record('federation.friend_removed', remote, local);
      this.removed(
        {
          actorId: remote.id,
          otherActorId: local.id,
          outgoingUri: followUri ?? null,
          incomingUri: removed.uri,
        },
        forgotten,
      );
      this.outbox.notify();
    }
  }

  /**
   * The local person and the remote actor of the follow `followUri` names,
   * if it is a local person's follow of the actor `remoteUri` names. The
   * Follow is never fetched: its id is ours, and matched with what we sent.
   */
  private async outgoing(
    remoteUri: string,
    followUri: string,
  ): Promise<{ local: Actor; remote: Actor } | null> {
    const [row] = await this.db.query<{ local: string; remote: string }[]>(
      `SELECT follow.follower_actor_id AS local, follow.followed_actor_id AS remote
         FROM follows follow
         JOIN actors local
           ON local.id = follow.follower_actor_id
           AND local.domain IS NULL
           AND local.type = 'person'
         JOIN actors remote
           ON remote.id = follow.followed_actor_id
           AND remote.domain IS NOT NULL
        WHERE remote.uri = $1 AND follow.uri = $2`,
      [remoteUri, followUri],
    );
    if (!row) return null;
    const actors = await this.db
      .getRepository(Actor)
      .findBy({ id: In([row.local, row.remote]) });
    const local = actors.find((actor) => actor.id === row.local);
    const remote = actors.find((actor) => actor.id === row.remote);
    return local && remote ? { local, remote } : null;
  }

  /**
   * Records in the outbox, in the transaction `manager` of the change it
   * tells, the `type` of activity the local person `local` sends the remote
   * one about the Follow `followUri` (`FollowActivity`): FollowActivities
   * sends it once committed, after what the pair's earlier changes send.
   * The change can't be committed without it, so retrying the activity
   * that made it, which would find nothing left to change, is never what
   * gets it sent.
   */
  private async answer(
    manager: EntityManager,
    type: FollowActivityMessage['type'],
    local: Actor,
    remote: Actor,
    followUri: string,
  ): Promise<void> {
    await this.outbox.add(
      manager,
      followActivity({
        type,
        localActorId: local.id,
        remoteActorId: remote.id,
        followUri,
      }),
    );
  }

  /** After the change is committed; listeners run on their own (notifications). */
  private emit<Name extends keyof FriendRequestEvents>(
    name: Name,
    event: FriendRequestEvents[Name],
  ): void {
    this.events.emit(name, event);
  }

  /**
   * A friendship the remote person ended, once committed. What was stored
   * for their friends went with it when nobody here is one any more
   * (`forgetPostsForFriends()`, `forgotten`): notifications about it go
   * (NotificationListeners). Nothing is recorded for FriendFederation to
   * send back: the side that ended it isn't local (what ends the other
   * half, the change recorded for FollowActivities, `answer()`).
   */
  private removed(event: FriendRemovedEvent, forgotten: string[] = []): void {
    this.events.emit(FRIEND_EVENTS.removed, event);
    for (const postId of forgotten) {
      this.events.emit(POST_EVENTS.deleted, { postId } satisfies PostEvent);
    }
  }

  private record(event: ActivityEvent, remote: Actor, local: Actor): void {
    this.activity.record(event, {
      actorId: remote.id,
      targetActorId: local.id,
    });
  }
}

/** The words sent with a Follow, as plain text a request may keep; else null. */
function messageOf(follow: FollowActivity): string | null {
  const content = follow.content?.toString();
  if (!content) return null;
  const parsed = messageSchema.safeParse(
    htmlToPlainText(content, MESSAGE_LENGTH),
  );
  return parsed.success ? parsed.data : null;
}

async function setUri(
  manager: EntityManager,
  follow: Follow,
  uri: string,
): Promise<void> {
  if (follow.uri !== uri)
    await manager.update(Follow, { id: follow.id }, { uri });
}
