import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, In, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { newId } from '../common/ids.js';
import { friendIdsSql } from '../posts/post-visibility.js';
import { Follow } from './follow.entity.js';

/**
 * Where two people stand, seen by one of them:
 * - `none`: not friends, and no request either way.
 * - `friends`: each follows the other (both follows accepted).
 * - `requested`: the viewer asked, and the other hasn't answered.
 * - `incoming`: the other asked the viewer.
 */
export const FRIENDSHIPS = [
  'none',
  'friends',
  'requested',
  'incoming',
] as const;
export type Friendship = (typeof FRIENDSHIPS)[number];

/** Reads where two actors stand from their follows (FRIENDSHIPS). */
export function friendshipOf(
  mine: Pick<Follow, 'status'> | null,
  theirs: Pick<Follow, 'status'> | null,
): Friendship {
  if (mine?.status === 'accepted' && theirs?.status === 'accepted')
    return 'friends';
  if (theirs?.status === 'pending') return 'incoming';
  if (mine?.status === 'pending') return 'requested';
  return 'none';
}

/** Where to deliver to a follower on another server. */
export interface RemoteFollower {
  /** The follower's ActivityPub id. */
  uri: string;
  inboxUrl: string;
  sharedInboxUrl: string | null;
}

@Injectable()
export class FollowsService {
  constructor(
    @InjectRepository(Follow) private readonly follows: Repository<Follow>,
  ) {}

  /**
   * Records an accepted follow. Following again (a server that lost track,
   * or a new Follow after an Undo) keeps the one row and takes the new
   * activity's id. `manager`: the caller's transaction, if any.
   */
  async accept(
    followerActorId: string,
    followedActorId: string,
    uri: string | null,
    manager: EntityManager = this.follows.manager,
  ): Promise<void> {
    await manager
      .createQueryBuilder()
      .insert()
      .into(Follow)
      .values({
        id: newId(),
        followerActorId,
        followedActorId,
        status: 'accepted',
        uri,
      })
      .orUpdate(
        ['status', 'uri', 'updated_at'],
        ['follower_actor_id', 'followed_actor_id'],
      )
      .execute();
  }

  /**
   * Ends a follow, or a request to follow. With `uri`, only the one that
   * Follow activity made: a late Undo of an earlier Follow leaves a newer one
   * standing. The follow it ended (a request while `pending`), or null when
   * there was none. `manager`: the caller's transaction, if any.
   */
  async remove(
    followerActorId: string,
    followedActorId: string,
    uri?: string,
    manager: EntityManager = this.follows.manager,
  ): Promise<Pick<Follow, 'id' | 'status'> | null> {
    const { raw } = await manager
      .createQueryBuilder()
      .delete()
      .from(Follow)
      .where({
        followerActorId,
        followedActorId,
        ...(uri === undefined ? {} : { uri }),
      })
      .returning(['id', 'status'])
      .execute();
    const [row] = raw as Pick<Follow, 'id' | 'status'>[];
    return row ?? null;
  }

  /**
   * Locks both actors' rows until the caller's transaction ends, so changes
   * to the follows between them go one at a time: two requests crossing
   * (each asking the other) end as friends, not as two requests. `FOR NO KEY
   * UPDATE`: another such lock, or a read `FOR SHARE`, waits for it; rows
   * that only refer to the actors (a like, a comment: their foreign keys
   * take `FOR KEY SHARE`) don't, so writing one never waits for a
   * friendship change, nor deadlocks with one that deletes posts
   * (forgetPostsForFriends()).
   */
  async lock(
    manager: EntityManager,
    actorId: string,
    otherActorId: string,
  ): Promise<void> {
    await manager.query(
      'SELECT id FROM actors WHERE id = ANY($1) ORDER BY id FOR NO KEY UPDATE',
      [[actorId, otherActorId]],
    );
  }

  /**
   * The follows between the two, either way, read after locking both actors
   * (`lock()`) in the caller's transaction: `mine` of `actorId` following
   * `otherActorId`, `theirs` the other way.
   */
  async pair(
    manager: EntityManager,
    actorId: string,
    otherActorId: string,
  ): Promise<{ mine: Follow | null; theirs: Follow | null }> {
    await this.lock(manager, actorId, otherActorId);
    return this.between(manager, actorId, otherActorId);
  }

  /** The follows between the two, either way, as `pair()` names them, unlocked. */
  async between(
    manager: EntityManager,
    actorId: string,
    otherActorId: string,
  ): Promise<{ mine: Follow | null; theirs: Follow | null }> {
    const [mine, theirs] = await Promise.all([
      manager.findOneBy(Follow, {
        followerActorId: actorId,
        followedActorId: otherActorId,
      }),
      manager.findOneBy(Follow, {
        followerActorId: otherActorId,
        followedActorId: actorId,
      }),
    ]);
    return { mine, theirs };
  }

  /**
   * Makes two people friends: both follows accepted, in the caller's
   * transaction, which has locked both actors' rows. The two rows are written
   * anew, so their time-ordered ids say when the friendship began and the
   * list of friends reads latest first. `uris` keeps the Follow activity ids
   * of follows that went to or came from another server: `mine` for
   * `actorId` following `otherActorId`, `theirs` for the other way; null by
   * default. When the friendship began.
   */
  async befriend(
    manager: EntityManager,
    actorId: string,
    otherActorId: string,
    uris: { mine?: string | null; theirs?: string | null } = {},
  ): Promise<Date> {
    await manager.delete(Follow, {
      followerActorId: actorId,
      followedActorId: otherActorId,
    });
    await manager.delete(Follow, {
      followerActorId: otherActorId,
      followedActorId: actorId,
    });
    const rows = [
      {
        followerActorId: actorId,
        followedActorId: otherActorId,
        uri: uris.mine,
      },
      {
        followerActorId: otherActorId,
        followedActorId: actorId,
        uri: uris.theirs,
      },
    ].map(({ uri, ...pair }) =>
      manager.create(Follow, {
        id: newId(),
        ...pair,
        status: 'accepted',
        uri: uri ?? null,
        message: null,
      }),
    );
    await manager.insert(Follow, rows);
    const row = await manager.findOneByOrFail(Follow, { id: rows[0].id });
    return row.updatedAt;
  }

  /** Where `viewerActorId` and `otherActorId` stand (FRIENDSHIPS). */
  async friendship(
    viewerActorId: string,
    otherActorId: string,
    manager: EntityManager = this.follows.manager,
  ): Promise<Friendship> {
    if (viewerActorId === otherActorId) return 'none';
    const rows = await manager.find(Follow, {
      select: { followerActorId: true, status: true },
      where: [
        { followerActorId: viewerActorId, followedActorId: otherActorId },
        { followerActorId: otherActorId, followedActorId: viewerActorId },
      ],
    });
    return friendshipOf(
      rows.find((row) => row.followerActorId === viewerActorId) ?? null,
      rows.find((row) => row.followerActorId === otherActorId) ?? null,
    );
  }

  /** Of these actors, those who are `actorId`'s friends. */
  async friendsAmong(
    actorId: string,
    ids: readonly string[],
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.follows.manager
      .createQueryBuilder(Actor, 'actor')
      .select('actor.id')
      .where('actor.id IN (:...ids)', { ids })
      .andWhere(`actor.id IN (${friendIdsSql('actorId')})`, { actorId })
      .getMany();
    return new Set(rows.map((row) => row.id));
  }

  /** How many follow the actor (accepted follows). */
  count(followedActorId: string): Promise<number> {
    return this.follows.countBy({ followedActorId, status: 'accepted' });
  }

  /** How many friends the actor has: people it follows who follow it back (both accepted). */
  friendCount(actorId: string): Promise<number> {
    return this.follows
      .createQueryBuilder('mine')
      .innerJoin(
        Follow,
        'theirs',
        `theirs.followerActorId = mine.followedActorId
          AND theirs.followedActorId = mine.followerActorId
          AND theirs.status = 'accepted'`,
      )
      .where('mine.followerActorId = :actorId', { actorId })
      .andWhere("mine.status = 'accepted'")
      .getCount();
  }

  /**
   * How many other servers the actor is connected to: the distinct servers of
   * the remote actors that follow it or that it follows (accepted follows).
   */
  async remoteServerCount(actorId: string): Promise<number> {
    const row = await this.follows.manager
      .createQueryBuilder(Actor, 'actor')
      .select('COUNT(DISTINCT actor.domain)', 'count')
      .innerJoin(
        Follow,
        'follow',
        `(follow.followerActorId = actor.id AND follow.followedActorId = :actorId)
          OR (follow.followedActorId = actor.id AND follow.followerActorId = :actorId)`,
        { actorId },
      )
      .where('actor.domain IS NOT NULL')
      .andWhere('follow.status = :status', { status: 'accepted' })
      .getRawOne<{ count: string }>();
    return Number(row?.count ?? 0);
  }

  /**
   * The followers on other servers of any of these actors, each once: whom
   * to deliver their activities to.
   */
  async remoteFollowers(
    followedActorIds: readonly string[],
  ): Promise<RemoteFollower[]> {
    if (followedActorIds.length === 0) return [];
    const actors = await this.follows.manager
      .createQueryBuilder(Actor, 'actor')
      .where('actor.domain IS NOT NULL')
      .andWhere(
        (query) =>
          `actor.id IN ${query
            .subQuery()
            .select('follow.followerActorId')
            .from(Follow, 'follow')
            .where({
              followedActorId: In([...followedActorIds]),
              status: 'accepted',
            })
            .getQuery()}`,
      )
      .orderBy('actor.id')
      .getMany();
    return actors.map(toRemoteFollower);
  }

  /**
   * The actor's friends on other servers (both follows accepted), not who
   * only follows them: whom to deliver what is for their friends alone.
   */
  async remoteFriends(actorId: string): Promise<RemoteFollower[]> {
    const actors = await this.follows.manager
      .createQueryBuilder(Actor, 'actor')
      .where('actor.domain IS NOT NULL')
      .andWhere(`actor.id IN (${friendIdsSql('actorId')})`, { actorId })
      .orderBy('actor.id')
      .getMany();
    return actors.map(toRemoteFollower);
  }

  /**
   * The active members of the group `groupActorId` who live on other
   * servers (none when it is no group): their servers get what is on its
   * wall, posts for its members too (GroupMembershipFederation told them
   * of the membership), and the changes of the group itself.
   */
  async remoteMembers(groupActorId: string): Promise<RemoteFollower[]> {
    const actors = await this.follows.manager
      .createQueryBuilder(Actor, 'actor')
      .where('actor.domain IS NOT NULL')
      .andWhere(
        `actor.id IN (SELECT "m"."member_actor_id" FROM "group_members" "m"
          WHERE "m"."group_actor_id" = :group AND "m"."status" = 'active')`,
        { group: groupActorId },
      )
      .orderBy('actor.id')
      .getMany();
    return actors.map(toRemoteFollower);
  }

  /**
   * The groups on other servers the actor is an active member of: people
   * there see the member's name and avatar, so their servers are told when
   * those change.
   */
  async remoteGroupsOf(memberActorId: string): Promise<RemoteFollower[]> {
    const actors = await this.follows.manager
      .createQueryBuilder(Actor, 'actor')
      .where('actor.domain IS NOT NULL')
      .andWhere(
        `actor.id IN (SELECT "m"."group_actor_id" FROM "group_members" "m"
          WHERE "m"."member_actor_id" = :member AND "m"."status" = 'active')`,
        { member: memberActorId },
      )
      .orderBy('actor.id')
      .getMany();
    return actors.map(toRemoteFollower);
  }
}

function toRemoteFollower(actor: Actor): RemoteFollower {
  return {
    uri: actor.uri,
    inboxUrl: actor.inboxUrl,
    sharedInboxUrl: actor.sharedInboxUrl,
  };
}
