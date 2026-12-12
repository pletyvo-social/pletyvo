import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { newId } from '../common/ids.js';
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
   * activity's id.
   */
  async accept(
    followerActorId: string,
    followedActorId: string,
    uri: string | null,
  ): Promise<void> {
    await this.follows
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
   * standing. False when there was none.
   */
  async remove(
    followerActorId: string,
    followedActorId: string,
    uri?: string,
  ): Promise<boolean> {
    const { affected } = await this.follows.delete({
      followerActorId,
      followedActorId,
      ...(uri === undefined ? {} : { uri }),
    });
    return !!affected;
  }

  /** Where `viewerActorId` and `otherActorId` stand (FRIENDSHIPS). */
  async friendship(
    viewerActorId: string,
    otherActorId: string,
  ): Promise<Friendship> {
    if (viewerActorId === otherActorId) return 'none';
    const rows = await this.follows.find({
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
    return actors.map((actor) => ({
      uri: actor.uri,
      inboxUrl: actor.inboxUrl,
      sharedInboxUrl: actor.sharedInboxUrl,
    }));
  }
}
