import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { Brackets, DataSource, type EntityManager } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { newId } from '../common/ids.js';
import { Follow } from '../follows/follow.entity.js';
import { type Friendship, friendshipOf } from '../follows/follows.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { User } from '../users/user.entity.js';
import { FRIEND_EVENTS, type FriendEvent } from './friend.events.js';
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
 * waiting for an answer, and accepting it makes the follow back. For now
 * between people of this server; people on other servers come with
 * federated follows.
 */
@Injectable()
export class FriendsService {
  private readonly logger = new Logger(FriendsService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly urls: InstanceUrls,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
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
    const other = await this.person(user, address);
    const [{ mine, theirs }, actors, mutual] = await Promise.all([
      this.follows(this.db.manager, user, other),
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
   * with a new request.
   */
  async request(
    user: User,
    address: string,
    message?: string,
  ): Promise<FriendView> {
    const other = await this.person(user, address);
    const { friendship, since, event, sent, changed } =
      await this.db.transaction(async (manager) => {
        const { mine, theirs } = await this.pair(manager, user, other);
        if (friendshipOf(mine, theirs) === 'friends')
          return { friendship: 'friends' as const, since: mine!.updatedAt };
        if (theirs?.status === 'pending') {
          const since = await this.befriend(manager, user, other);
          return {
            friendship: 'friends' as const,
            since,
            event: 'friend.accepted' as const,
            changed: {
              name: FRIEND_EVENTS.accepted,
              requestId: theirs.id,
              fromActorId: other.id,
              toActorId: user.actorId,
            },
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
        const row = manager.create(Follow, {
          id: newId(),
          followerActorId: user.actorId,
          followedActorId: other.id,
          status: 'pending',
          uri: null,
          message: message ?? null,
        });
        await manager.insert(Follow, row);
        return {
          friendship: 'requested' as const,
          since: row.createdAt,
          event: 'friend.requested' as const,
          sent: row.message,
          changed: {
            name: FRIEND_EVENTS.requested,
            requestId: row.id,
            fromActorId: user.actorId,
            toActorId: other.id,
          },
        };
      });
    if (event) this.record(event, user, other);
    if (changed) this.emit(changed);
    return this.view(user, other, friendship, since, sent ?? null);
  }

  /** Accepts the request `handle` sent the user. */
  async accept(user: User, handle: string): Promise<FriendView> {
    const other = await this.person(user, handle);
    const { since, requestId } = await this.db.transaction(async (manager) => {
      const { mine, theirs } = await this.pair(manager, user, other);
      if (friendshipOf(mine, theirs) === 'friends')
        return { since: mine!.updatedAt, requestId: null };
      if (theirs?.status !== 'pending') throw requestNotFound();
      return {
        since: await this.befriend(manager, user, other),
        requestId: theirs.id,
      };
    });
    if (requestId) {
      this.record('friend.accepted', user, other);
      this.emit({
        name: FRIEND_EVENTS.accepted,
        requestId,
        fromActorId: other.id,
        toActorId: user.actorId,
      });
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
    const other = await this.person(user, handle);
    const { event, changed } = await this.db.transaction(async (manager) => {
      const { mine, theirs } = await this.pair(manager, user, other);
      if (direction !== 'outgoing' && theirs?.status === 'pending') {
        await manager.delete(Follow, { id: theirs.id });
        return {
          event: 'friend.request_declined' as const,
          changed: {
            name: FRIEND_EVENTS.declined,
            requestId: theirs.id,
            fromActorId: other.id,
            toActorId: user.actorId,
          },
        };
      }
      if (direction !== 'incoming' && mine?.status === 'pending') {
        await manager.delete(Follow, { id: mine.id });
        return {
          event: 'friend.request_withdrawn' as const,
          changed: {
            name: FRIEND_EVENTS.withdrawn,
            requestId: mine.id,
            fromActorId: user.actorId,
            toActorId: other.id,
          },
        };
      }
      throw requestNotFound();
    });
    this.record(event, user, other);
    this.emit(changed);
  }

  /** Ends a friendship: neither follows the other any more. */
  async unfriend(user: User, handle: string): Promise<void> {
    const other = await this.person(user, handle);
    await this.db.transaction(async (manager) => {
      const { mine, theirs } = await this.pair(manager, user, other);
      if (friendshipOf(mine, theirs) !== 'friends')
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FRIENDS',
          'errors.friends.notFriends',
        );
      await manager.delete(Follow, { id: mine!.id });
      await manager.delete(Follow, { id: theirs!.id });
    });
    this.record('friend.removed', user, other);
  }

  /**
   * Both follows accepted; when it happened. The two rows are written anew,
   * so their time-ordered ids say when the friendship began and the list of
   * friends reads latest first.
   */
  private async befriend(
    manager: EntityManager,
    user: User,
    other: Actor,
  ): Promise<Date> {
    await manager.delete(Follow, {
      followerActorId: user.actorId,
      followedActorId: other.id,
    });
    await manager.delete(Follow, {
      followerActorId: other.id,
      followedActorId: user.actorId,
    });
    const rows = [
      [user.actorId, other.id],
      [other.id, user.actorId],
    ].map(([followerActorId, followedActorId]) =>
      manager.create(Follow, {
        id: newId(),
        followerActorId,
        followedActorId,
        status: 'accepted',
        uri: null,
        message: null,
      }),
    );
    await manager.insert(Follow, rows);
    const row = await manager.findOneByOrFail(Follow, { id: rows[0].id });
    return row.updatedAt;
  }

  /**
   * The follows between the two, read after locking both people's actors, so
   * two requests crossing (each asking the other) end as friends, not as two
   * requests.
   */
  private async pair(
    manager: EntityManager,
    user: User,
    other: Actor,
  ): Promise<{ mine: Follow | null; theirs: Follow | null }> {
    await manager.query(
      'SELECT id FROM actors WHERE id = ANY($1) ORDER BY id FOR UPDATE',
      [[user.actorId, other.id]],
    );
    return this.follows(manager, user, other);
  }

  /** The follows between the two, either way. */
  private async follows(
    manager: EntityManager,
    user: User,
    other: Actor,
  ): Promise<{ mine: Follow | null; theirs: Follow | null }> {
    const [mine, theirs] = await Promise.all([
      manager.findOneBy(Follow, {
        followerActorId: user.actorId,
        followedActorId: other.id,
      }),
      manager.findOneBy(Follow, {
        followerActorId: other.id,
        followedActorId: user.actorId,
      }),
    ]);
    return { mine, theirs };
  }

  /**
   * A local person by username or handle, whose profile the user may see. An
   * address on another server is refused for now; the user themselves too.
   */
  private async person(user: User, address: string): Promise<Actor> {
    const name = this.urls.localName(address);
    if (name === null) {
      if (/^@?[^@\s]+@[^@\s]+$/.test(address))
        throw new AppException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'REMOTE_FRIENDS_UNSUPPORTED',
          'errors.friends.remoteUnsupported',
        );
      throw personNotFound();
    }
    const actor = await this.actors.findLocal(name);
    if (!actor || actor.type !== 'person') throw personNotFound();
    if (actor.id === user.actorId)
      throw new AppException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'FRIEND_SELF',
        'errors.friends.self',
      );
    if (!(await this.profiles.settingsIfVisible(actor.id, user)))
      throw personNotFound();
    return actor;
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

  /** After the change is committed; listeners run on their own (notifications). */
  private emit({
    name,
    ...event
  }: FriendEvent & {
    name: (typeof FRIEND_EVENTS)[keyof typeof FRIEND_EVENTS];
  }): void {
    this.events.emit(name, event satisfies FriendEvent);
  }

  private record(event: ActivityEvent, user: User, other: Actor): void {
    this.activity.record(event, {
      userId: user.id,
      actorId: user.actorId,
      targetActorId: other.id,
    });
  }
}

const requestNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'FRIEND_REQUEST_NOT_FOUND',
    'errors.friends.requestNotFound',
  );
