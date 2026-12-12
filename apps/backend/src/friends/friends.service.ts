import { HttpStatus, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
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
import type { FriendPage, FriendView } from './friend.views.js';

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
    { cursor, limit }: FriendsQuery,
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
    if (cursor) builder.andWhere('mine.id < :cursor', { cursor });
    const rows = await builder
      .orderBy('mine.id', 'DESC')
      .limit(limit + 1)
      .getMany();
    return this.page(rows, limit, (row) => row.followedActorId, 'friends');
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
      rows,
      limit,
      (row) => (incoming ? row.followerActorId : row.followedActorId),
      incoming ? 'incoming' : 'requested',
    );
  }

  /**
   * Asks `address` to be friends. Asking someone who already asked the user
   * accepts their request; asking again changes nothing.
   */
  async request(user: User, address: string): Promise<FriendView> {
    const other = await this.person(user, address);
    const { friendship, since, event, changed } = await this.db.transaction(
      async (manager) => {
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
          return { friendship: 'requested' as const, since: mine.createdAt };
        // An accepted follow of someone who doesn't follow back (left from
        // before): a request again.
        if (mine) await manager.delete(Follow, { id: mine.id });
        const row = manager.create(Follow, {
          id: newId(),
          followerActorId: user.actorId,
          followedActorId: other.id,
          status: 'pending',
          uri: null,
        });
        await manager.insert(Follow, row);
        return {
          friendship: 'requested' as const,
          since: row.createdAt,
          event: 'friend.requested' as const,
          changed: {
            name: FRIEND_EVENTS.requested,
            requestId: row.id,
            fromActorId: user.actorId,
            toActorId: other.id,
          },
        };
      },
    );
    if (event) this.record(event, user, other);
    if (changed) this.emit(changed);
    return this.view(other, friendship, since);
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
    return this.view(other, 'friends', since);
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

  private async page(
    rows: Follow[],
    limit: number,
    otherOf: (row: Follow) => string,
    friendship: Friendship,
  ): Promise<FriendPage> {
    const page = rows.slice(0, limit);
    const actors = await this.profiles.summaries(page.map(otherOf));
    return {
      items: page.flatMap((row) => {
        const actor = actors.get(otherOf(row));
        if (!actor) return [];
        return [
          {
            actor,
            friendship,
            since: friendship === 'friends' ? row.updatedAt : row.createdAt,
          },
        ];
      }),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  private async view(
    other: Actor,
    friendship: Friendship,
    since: Date,
  ): Promise<FriendView> {
    const actors = await this.profiles.summaries([other.id]);
    return { actor: actors.get(other.id)!, friendship, since };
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
