import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import type { InboxContext } from '@fedify/fedify';
import {
  Accept,
  type Activity,
  Follow as FollowActivity,
  type Recipient,
  Reject,
  Undo,
} from '@fedify/vocab';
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
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
} from './federation.service.js';
import { actorIdentifier } from './actor-identifier.js';
import type { FederatedActor } from './federated-actors.service.js';
import {
  FriendActivityChain,
  recipientOf,
  sendFriendActivity,
} from './friend-activities.js';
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
 * cross, or arrive twice, end the same. Events are emitted, and answers
 * sent, once it is committed: answers after what the pair's earlier changes
 * send (FriendActivityChain, shared with FriendFederation). Changes made
 * here emit friend events with the remote person as the side that acted,
 * so nothing that reacts to them sends them back.
 *
 * A friendship is two accepted follows: when one ends, the other ends too,
 * and the other server is told only when a row was in fact deleted, which
 * ends any back and forth.
 */
@Injectable()
export class RemoteFriendships {
  private readonly logger = new Logger('Federation');

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly follows: FollowsService,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    private readonly chain: FriendActivityChain,
    @Inject(FEDERATION_SETTINGS)
    private readonly settings: FederationSettings,
  ) {}

  /**
   * `remote` follows the local person `target` (`follow`, checked and with an
   * id): a friend request, or, when the person asked them first, a
   * friendship, which is answered with an Accept. Already friends, or a
   * follower from before requests, the follow takes the new Follow's id and
   * is answered again; a request sent again only takes its id.
   */
  async followed(
    ctx: InboxContext<void>,
    follow: FollowActivity,
    follower: Recipient,
    remote: Actor,
    target: FederatedActor,
  ): Promise<void> {
    const local = target.actor;
    const followUri = follow.id!.href;
    const message = messageOf(follow);
    const { answer, accepted, requested } = await this.db.transaction(
      async (manager) => {
        const { mine, theirs } = await this.follows.pair(
          manager,
          local.id,
          remote.id,
        );
        if (mine?.status === 'accepted' && theirs?.status === 'accepted') {
          await setUri(manager, theirs, followUri);
          return { answer: true };
        }
        if (mine) {
          // The person asked them first: this Follow says yes.
          await this.follows.befriend(manager, local.id, remote.id, {
            mine: mine.uri,
            theirs: followUri,
          });
          return { answer: true, accepted: mine };
        }
        if (theirs) {
          await setUri(manager, theirs, followUri);
          // A request still waits for the person; a follow from before
          // requests stays one, answered again (its server lost track).
          return { answer: theirs.status === 'accepted' };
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
        return { answer: false, requested: row.id };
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
    if (answer) {
      const actorUri = ctx.getActorUri(target.identifier);
      await this.send(
        ctx,
        target.identifier,
        local,
        remote,
        follower,
        new Accept({
          // A Follow can come again: each answer is new.
          id: new URL(`#accepts/${newId()}`, actorUri),
          actor: actorUri,
          object: new FollowActivity({
            id: new URL(followUri),
            actor: new URL(remote.uri),
            object: actorUri,
          }),
        }),
      );
    }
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
    }
    return true;
  }

  /**
   * The actor `signerUri` names rejects a local person's Follow, by its id:
   * turns down their request, or ends the follow. False when that is no
   * follow of theirs by a local person. Friends until then, the friendship
   * ends, and their server is told their own follow is gone too.
   */
  async rejected(
    ctx: InboxContext<void>,
    signerUri: string,
    followUri: string,
  ): Promise<boolean> {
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
        return {
          removed: theirs,
          forgotten: await forgetPostsForFriends(manager, remote.id),
        };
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
      if (removed.uri) {
        const identifier = identifierOf(local);
        const actorUri = ctx.getActorUri(identifier);
        await this.send(
          ctx,
          identifier,
          local,
          remote,
          recipientOf(remote),
          new Reject({
            id: new URL(`#rejects/${newId()}`, actorUri),
            actor: actorUri,
            object: new FollowActivity({
              id: new URL(removed.uri),
              actor: new URL(remote.uri),
              object: actorUri,
            }),
          }),
        );
      }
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
    ctx: InboxContext<void>,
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
        return {
          removed: mine,
          forgotten: await forgetPostsForFriends(manager, remote.id),
        };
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
      if (removed.uri) {
        const identifier = identifierOf(local);
        const actorUri = ctx.getActorUri(identifier);
        await this.send(
          ctx,
          identifier,
          local,
          remote,
          recipientOf(remote),
          new Undo({
            id: new URL(`#undos/${newId()}`, actorUri),
            actor: actorUri,
            object: new FollowActivity({
              id: new URL(removed.uri),
              actor: actorUri,
              object: new URL(remote.uri),
            }),
          }),
        );
      }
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
   * Sends `activity` from the local person (`local`, Fedify's `identifier`)
   * to the remote one, after what it answers is committed and after what
   * the pair's earlier changes send (FriendActivityChain). Follow traffic
   * between the two goes out in order. A failure is logged: the change
   * stands, and retrying the activity that made it would find nothing left
   * to change, nor anything to send.
   */
  private send(
    ctx: InboxContext<void>,
    identifier: string,
    local: Actor,
    remote: Actor,
    recipient: Recipient,
    activity: Activity,
  ): Promise<void> {
    return this.chain.run(local.id, remote.id, () =>
      sendFriendActivity(
        ctx,
        identifier,
        remote,
        recipient,
        activity,
        this.logger,
        this.settings.allowInsecure,
      ),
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
   * (NotificationListeners). FriendFederation sends nothing back for it:
   * the side that ended it isn't local.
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

/** A local actor's Fedify identifier (`users/{name}`). */
function identifierOf(actor: Actor): string {
  return actorIdentifier({ type: actor.type, name: actor.username ?? '' });
}
