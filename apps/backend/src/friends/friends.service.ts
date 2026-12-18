import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Outbox } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import { Brackets, DataSource, type EntityManager } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { newId } from '../common/ids.js';
import {
  friendChange,
  friendRemoved,
} from '../federation/federation-outbox.js';
import { forgetPostsForFriends } from '../federation/posts-for-friends.js';
import { RemoteActors } from '../federation/remote-actors.js';
import { Follow } from '../follows/follow.entity.js';
import {
  FollowsService,
  type Friendship,
  friendshipOf,
} from '../follows/follows.service.js';
import { parseAddress } from '../instance/address.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { POST_EVENTS, type PostEvent } from '../posts/post.events.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { User } from '../users/user.entity.js';
import {
  FRIEND_EVENTS,
  type FriendRemovedEvent,
  type FriendRequestEvents,
} from './friend.events.js';
import type {
  FriendRequestsQuery,
  FriendsQuery,
  RequestDirection,
} from './friend.schemas.js';
import type {
  FriendLookup,
  FriendPage,
  FriendSummary,
  FriendView,
} from './friend.views.js';

/** `%` and `_` match themselves in a LIKE pattern built from `text`. */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/**
 * The user's friends (`$1`, an actor id) as a subquery of actor ids: the
 * people the user follows who follow back, both follows accepted.
 */
const FRIENDS_OF = `
  SELECT mine.followed_actor_id AS id
  FROM follows mine
  JOIN follows theirs
    ON theirs.follower_actor_id = mine.followed_actor_id
    AND theirs.followed_actor_id = mine.follower_actor_id
    AND theirs.status = 'accepted'
  WHERE mine.follower_actor_id = $1 AND mine.status = 'accepted'`;

const personNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'PROFILE_NOT_FOUND',
    'errors.profiles.notFound',
  );

/**
 * Friends are two people who follow each other: a request is a follow
 * waiting for an answer, and accepting it makes the follow back. The other
 * person may be on another server: their follows carry the ids of the
 * Follow activities that made them, and every change the user makes is sent
 * there once committed (FriendFederation), recorded in the outbox in the
 * transaction that makes it (`tell()`).
 */
@Injectable()
export class FriendsService {
  private readonly logger = new Logger(FriendsService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly actors: ActorsService,
    private readonly follows: FollowsService,
    private readonly remote: RemoteActors,
    private readonly profiles: ProfilesService,
    private readonly urls: InstanceUrls,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    private readonly outbox: Outbox<EntityManager>,
  ) {}

  /** The user's friends, the latest first. */
  async friends(
    user: User,
    { query, server, cursor, limit }: FriendsQuery,
  ): Promise<FriendPage> {
    const builder = this.db
      .getRepository(Follow)
      .createQueryBuilder('mine')
      .innerJoin(
        Follow,
        'theirs',
        `theirs.followerActorId = mine.followedActorId
          AND theirs.followedActorId = mine.followerActorId
          AND theirs.status = 'accepted'`,
      )
      .where('mine.followerActorId = :me', { me: user.actorId })
      .andWhere("mine.status = 'accepted'");
    if (query || server)
      builder.innerJoin(Actor, 'actor', 'actor.id = mine.followedActorId');
    if (query)
      builder.andWhere(
        new Brackets((match) =>
          match
            .where('actor.displayName ILIKE :pattern')
            .orWhere('actor.username ILIKE :pattern'),
        ),
        { pattern: likePattern(query) },
      );
    if (server) {
      if (server === this.urls.domain.toLowerCase())
        builder.andWhere('actor.domain IS NULL');
      else builder.andWhere('actor.domain = :server', { server });
    }
    if (cursor) builder.andWhere('mine.id < :cursor', { cursor });
    const rows = await builder
      .orderBy('mine.id', 'DESC')
      .limit(limit + 1)
      .getMany();
    return this.page(
      user,
      rows,
      limit,
      (row) => row.followedActorId,
      'friends',
    );
  }

  /** How many friends and requests the user has, and on which servers. */
  async summary(user: User): Promise<FriendSummary> {
    const [servers, [pending]] = await Promise.all([
      this.db.query<{ domain: string | null; friends: number }[]>(
        `SELECT actor.domain, COUNT(*)::int AS friends
          FROM (${FRIENDS_OF}) friend
          JOIN actors actor ON actor.id = friend.id
          GROUP BY actor.domain`,
        [user.actorId],
      ),
      this.db.query<{ incoming: number; outgoing: number }[]>(
        `SELECT
            COUNT(*) FILTER (WHERE followed_actor_id = $1)::int AS incoming,
            COUNT(*) FILTER (WHERE follower_actor_id = $1)::int AS outgoing
          FROM follows
          WHERE status = 'pending'
            AND (followed_actor_id = $1 OR follower_actor_id = $1)`,
        [user.actorId],
      ),
    ]);
    const local = this.urls.domain.toLowerCase();
    return {
      friends: servers.reduce((sum, row) => sum + row.friends, 0),
      incoming: pending?.incoming ?? 0,
      outgoing: pending?.outgoing ?? 0,
      servers: servers
        .map((row) => ({
          domain: row.domain ?? local,
          local: row.domain === null,
          friends: row.friends,
        }))
        // This server first, then the most friends.
        .sort(
          (a, b) =>
            Number(b.local) - Number(a.local) ||
            b.friends - a.friends ||
            a.domain.localeCompare(b.domain),
        ),
    };
  }

  /**
   * Someone by address, and where the user stands with them: whom a request
   * would go to, before it is sent.
   */
  async lookup(user: User, address: string): Promise<FriendLookup> {
    const other = await this.person(user, address, 'resolve');
    const [{ mine, theirs }, actors, mutual] = await Promise.all([
      this.follows.between(this.db.manager, user.actorId, other.id),
      this.profiles.summaries([other.id]),
      this.mutual(user, [other.id]),
    ]);
    const friendship = friendshipOf(mine, theirs);
    const pending =
      friendship === 'incoming'
        ? theirs
        : friendship === 'requested'
          ? mine
          : null;
    return {
      actor: actors.get(other.id)!,
      friendship,
      since:
        friendship === 'friends'
          ? mine!.updatedAt
          : (pending?.createdAt ?? null),
      mutualFriends: mutual.get(other.id) ?? 0,
      message: pending?.message ?? null,
      summary: other.summary,
    };
  }

  /** Requests the user got (`incoming`) or made (`outgoing`), the latest first. */
  async requests(
    user: User,
    { direction, cursor, limit }: FriendRequestsQuery,
  ): Promise<FriendPage> {
    const incoming = direction === 'incoming';
    const builder = this.db
      .getRepository(Follow)
      .createQueryBuilder('follow')
      .where(
        incoming
          ? 'follow.followedActorId = :me'
          : 'follow.followerActorId = :me',
        { me: user.actorId },
      )
      .andWhere("follow.status = 'pending'");
    if (cursor) builder.andWhere('follow.id < :cursor', { cursor });
    const rows = await builder
      .orderBy('follow.id', 'DESC')
      .limit(limit + 1)
      .getMany();
    return this.page(
      user,
      rows,
      limit,
      (row) => (incoming ? row.followerActorId : row.followedActorId),
      incoming ? 'incoming' : 'requested',
    );
  }

  /**
   * Asks `address` to be friends. Asking someone who already asked the user
   * accepts their request; asking again changes nothing. `message` goes
   * with a new request. A request to someone on another server gets the id
   * of the Follow activity that carries it there.
   */
  async request(
    user: User,
    address: string,
    message?: string,
  ): Promise<FriendView> {
    const other = await this.person(user, address, 'resolve');
    await this.refuseUnseen(user, other);
    const { friendship, since, event, sent, changed } =
      await this.db.transaction(async (manager) => {
        const { mine, theirs } = await this.follows.pair(
          manager,
          user.actorId,
          other.id,
        );
        if (friendshipOf(mine, theirs) === 'friends')
          return { friendship: 'friends' as const, since: mine!.updatedAt };
        if (theirs?.status === 'pending') {
          const uris = this.followUris(user, other, mine, theirs);
          const since = await this.follows.befriend(
            manager,
            user.actorId,
            other.id,
            uris,
          );
          return {
            friendship: 'friends' as const,
            since,
            event: 'friend.accepted' as const,
            changed: await this.tell(manager, other, {
              name: FRIEND_EVENTS.accepted,
              requestId: theirs.id,
              fromActorId: other.id,
              toActorId: user.actorId,
              followUri: uris.theirs,
              followBackUri: uris.mine,
            }),
          };
        }
        if (mine?.status === 'pending')
          return {
            friendship: 'requested' as const,
            since: mine.createdAt,
            sent: mine.message,
          };
        // An accepted follow of someone who doesn't follow back (left from
        // before): a request again.
        if (mine) await manager.delete(Follow, { id: mine.id });
        const id = newId();
        const row = manager.create(Follow, {
          id,
          followerActorId: user.actorId,
          followedActorId: other.id,
          status: 'pending',
          uri:
            other.domain === null
              ? null
              : this.urls.followActivity(nameOf(user), id),
          message: message ?? null,
        });
        await manager.insert(Follow, row);
        return {
          friendship: 'requested' as const,
          since: row.createdAt,
          event: 'friend.requested' as const,
          sent: row.message,
          changed: await this.tell(manager, other, {
            name: FRIEND_EVENTS.requested,
            requestId: row.id,
            fromActorId: user.actorId,
            toActorId: other.id,
            followUri: row.uri,
          }),
        };
      });
    if (event) this.record(event, user, other);
    if (changed) this.emit(changed);
    return this.view(user, other, friendship, since, sent ?? null);
  }

  /**
   * Accepts the request `handle` sent the user, whatever became of the
   * user's own follow of them meanwhile (one their server accepted already
   * included).
   */
  async accept(user: User, handle: string): Promise<FriendView> {
    const other = await this.person(user, handle, 'known');
    await this.refuseUnseen(user, other);
    const { since, accepted } = await this.db.transaction(async (manager) => {
      const { mine, theirs } = await this.follows.pair(
        manager,
        user.actorId,
        other.id,
      );
      if (friendshipOf(mine, theirs) === 'friends')
        return { since: mine!.updatedAt, accepted: null };
      if (theirs?.status !== 'pending') throw requestNotFound();
      const uris = this.followUris(user, other, mine, theirs);
      return {
        since: await this.follows.befriend(
          manager,
          user.actorId,
          other.id,
          uris,
        ),
        accepted: await this.tell(manager, other, {
          name: FRIEND_EVENTS.accepted,
          requestId: theirs.id,
          fromActorId: other.id,
          toActorId: user.actorId,
          followUri: uris.theirs,
          followBackUri: uris.mine,
        }),
      };
    });
    if (accepted) {
      this.record('friend.accepted', user, other);
      this.emit(accepted);
    }
    return this.view(user, other, 'friends', since, null);
  }

  /**
   * Takes back the user's request to `handle` (`outgoing`), or turns down
   * theirs (`incoming`). With no direction, whichever is there.
   */
  async dropRequest(
    user: User,
    handle: string,
    direction?: RequestDirection,
  ): Promise<void> {
    const other = await this.person(user, handle, 'known', true);
    const { event, changed } = await this.db.transaction(async (manager) => {
      const { mine, theirs } = await this.follows.pair(
        manager,
        user.actorId,
        other.id,
      );
      if (direction !== 'outgoing' && theirs?.status === 'pending') {
        await manager.delete(Follow, { id: theirs.id });
        return {
          event: 'friend.request_declined' as const,
          changed: await this.tell(manager, other, {
            name: FRIEND_EVENTS.declined,
            requestId: theirs.id,
            fromActorId: other.id,
            toActorId: user.actorId,
            followUri: theirs.uri,
          }),
        };
      }
      if (direction !== 'incoming' && mine?.status === 'pending') {
        await manager.delete(Follow, { id: mine.id });
        return {
          event: 'friend.request_withdrawn' as const,
          changed: await this.tell(manager, other, {
            name: FRIEND_EVENTS.withdrawn,
            requestId: mine.id,
            fromActorId: user.actorId,
            toActorId: other.id,
            followUri: mine.uri,
          }),
        };
      }
      throw requestNotFound();
    });
    this.record(event, user, other);
    this.emit(changed);
  }

  /**
   * Ends a friendship: neither follows the other any more. With a person on
   * another server, what was stored for their friends goes with it once
   * nobody here is one (`forgetPostsForFriends()`).
   */
  async unfriend(user: User, handle: string): Promise<void> {
    const other = await this.person(user, handle, 'known', true);
    const { removed, forgotten } = await this.db.transaction(
      async (manager) => {
        const { mine, theirs } = await this.follows.pair(
          manager,
          user.actorId,
          other.id,
        );
        if (friendshipOf(mine, theirs) !== 'friends')
          throw new AppException(
            HttpStatus.NOT_FOUND,
            'NOT_FRIENDS',
            'errors.friends.notFriends',
          );
        await manager.delete(Follow, { id: mine!.id });
        await manager.delete(Follow, { id: theirs!.id });
        const removed: FriendRemovedEvent = {
          actorId: user.actorId,
          otherActorId: other.id,
          outgoingUri: mine!.uri,
          incomingUri: theirs!.uri,
        };
        if (other.domain === null) return { removed, forgotten: [] };
        const forgotten = await forgetPostsForFriends(manager, other.id);
        await this.outbox.add(manager, friendRemoved(removed));
        return { removed, forgotten };
      },
    );
    this.record('friend.removed', user, other);
    this.outbox.notify();
    this.events.emit(FRIEND_EVENTS.removed, removed);
    // Once committed: notifications about them go (NotificationListeners).
    for (const postId of forgotten) {
      this.events.emit(POST_EVENTS.deleted, { postId } satisfies PostEvent);
    }
  }

  /**
   * The Follow activity ids a friendship with `other` keeps
   * (FollowsService.befriend): theirs as it came, and the user's own. A
   * person on another server who asked first is sent the user's Follow
   * only now, so it gets an id now. None between people of this server.
   */
  private followUris(
    user: User,
    other: Actor,
    mine: Follow | null,
    theirs: Follow | null,
  ): { mine: string | null; theirs: string | null } {
    return {
      mine:
        mine?.uri ??
        (other.domain === null
          ? null
          : this.urls.followActivity(nameOf(user), newId())),
      theirs: theirs?.uri ?? null,
    };
  }

  /**
   * The person at `address`, whom the user may be friends with: never the
   * user. One here, by username or handle, whose profile the user may see.
   * One on another server (`@name@host`) is asked of their server
   * (`resolve`: to look them up or ask them), or taken as already known
   * here (`known`: to answer or end what is between them, with no wait on
   * their server). A person banned here is not found, except to end what is
   * between them (`ending`: turn down a request, unfriend).
   */
  private async person(
    user: User,
    address: string,
    mode: 'resolve' | 'known',
    ending = false,
  ): Promise<Actor> {
    const name = this.urls.localName(address);
    if (name === null) return this.remotePerson(user, address, mode);
    const actor = await this.actors.findLocal(name);
    if (!actor || actor.type !== 'person') throw personNotFound();
    if (actor.id === user.actorId)
      throw new AppException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'FRIEND_SELF',
        'errors.friends.self',
      );
    const settings = ending
      ? await this.profiles.settingsIfVisible(actor.id, user)
      : await this.profiles.settingsIfShown(actor.id, user);
    if (!settings) throw personNotFound();
    return actor;
  }

  private async remotePerson(
    user: User,
    address: string,
    mode: 'resolve' | 'known',
  ): Promise<Actor> {
    const parsed = parseAddress(address);
    if (!parsed) throw personNotFound();
    const { name, host } = parsed;
    const actor =
      mode === 'resolve'
        ? await this.remote.resolve(user, name, host)
        : await this.remote.known(name, host);
    if (actor?.type !== 'person') throw personNotFound();
    return actor;
  }

  /**
   * Refuses to make friends on another server while servers can't see the
   * user's profile: their actor there shows nothing of them but their keys
   * (FederatedActors), so a request or an answer from them would be lost
   * without a word. What ends a friendship, or a request, still goes
   * (FriendFederation).
   */
  private async refuseUnseen(user: User, other: Actor): Promise<void> {
    if (other.domain === null) return;
    // Seen as other servers see it: by nobody signed in (FederatedActors).
    if (await this.profiles.settingsIfVisible(user.actorId, null)) return;
    throw new AppException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'PROFILE_NOT_FEDERATED',
      'errors.friends.profileNotFederated',
    );
  }

  /**
   * How many friends the user has in common with each of `others`: people
   * who are friends of both. Those with none are left out.
   */
  private async mutual(
    user: User,
    others: readonly string[],
  ): Promise<Map<string, number>> {
    if (others.length === 0) return new Map();
    const rows = await this.db.query<{ other: string; count: number }[]>(
      `SELECT theirs.follower_actor_id AS other, COUNT(*)::int AS count
        FROM follows theirs
        JOIN follows back
          ON back.follower_actor_id = theirs.followed_actor_id
          AND back.followed_actor_id = theirs.follower_actor_id
          AND back.status = 'accepted'
        WHERE theirs.follower_actor_id = ANY($2::uuid[])
          AND theirs.status = 'accepted'
          AND theirs.followed_actor_id IN (${FRIENDS_OF})
        GROUP BY theirs.follower_actor_id`,
      [user.actorId, [...new Set(others)]],
    );
    return new Map(rows.map((row) => [row.other, row.count]));
  }

  private async page(
    user: User,
    rows: Follow[],
    limit: number,
    otherOf: (row: Follow) => string,
    friendship: Friendship,
  ): Promise<FriendPage> {
    const page = rows.slice(0, limit);
    const ids = page.map(otherOf);
    const [actors, mutual] = await Promise.all([
      this.profiles.summaries(ids),
      this.mutual(user, ids),
    ]);
    return {
      items: page.flatMap((row) => {
        const actor = actors.get(otherOf(row));
        if (!actor) return [];
        return [
          {
            actor,
            friendship,
            since: friendship === 'friends' ? row.updatedAt : row.createdAt,
            mutualFriends: mutual.get(otherOf(row)) ?? 0,
            message: friendship === 'friends' ? null : row.message,
          },
        ];
      }),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  private async view(
    user: User,
    other: Actor,
    friendship: Friendship,
    since: Date,
    message: string | null,
  ): Promise<FriendView> {
    const [actors, mutual] = await Promise.all([
      this.profiles.summaries([other.id]),
      // The change is committed by now: a count that fails to load is left
      // at 0 rather than turning the request or accept into an error.
      this.mutual(user, [other.id]).catch((error: unknown) => {
        this.logger.error(
          'Counting mutual friends failed',
          error instanceof Error ? error.stack : String(error),
        );
        return new Map<string, number>();
      }),
    ]);
    return {
      actor: actors.get(other.id)!,
      friendship,
      since,
      mutualFriends: mutual.get(other.id) ?? 0,
      message,
    };
  }

  /**
   * Records `change` in the outbox, in the transaction `manager` that makes
   * it, when `other` is on another server: FriendFederation sends it there
   * once committed (`emit()`). The change, as given.
   */
  private async tell<Change extends FriendChange>(
    manager: EntityManager,
    other: Actor,
    change: Change,
  ): Promise<Change> {
    if (other.domain !== null) {
      const { name, ...event } = change;
      await this.outbox.add(manager, friendChange(name, event));
    }
    return change;
  }

  /**
   * After the change is committed: the outbox hands what it recorded on at
   * once (`tell()`); listeners run on their own (notifications).
   */
  private emit({ name, ...event }: FriendChange): void {
    this.outbox.notify();
    this.events.emit(name, event);
  }

  private record(event: ActivityEvent, user: User, other: Actor): void {
    this.activity.record(event, {
      userId: user.id,
      actorId: user.actorId,
      targetActorId: other.id,
    });
  }
}

/** A change to a friend request: what it emits, with the event's name. */
type FriendChange = {
  [Name in keyof FriendRequestEvents]: FriendRequestEvents[Name] & {
    name: Name;
  };
}[keyof FriendRequestEvents];

const requestNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'FRIEND_REQUEST_NOT_FOUND',
    'errors.friends.requestNotFound',
  );

/** The user's local name: authentication loads the actor with the user. */
function nameOf(user: User): string {
  const name = user.actor?.username;
  if (!name) throw new Error('The signed-in user was loaded without its actor');
  return name;
}
