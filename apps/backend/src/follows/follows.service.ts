import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { newId } from '../common/ids.js';
import { Follow } from './follow.entity.js';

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

  /** How many follow the actor (accepted follows). */
  count(followedActorId: string): Promise<number> {
    return this.follows.countBy({ followedActorId, status: 'accepted' });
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
