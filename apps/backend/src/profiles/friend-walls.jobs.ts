import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { In, Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import {
  FRIEND_EVENTS,
  type FriendAcceptedEvent,
} from '../friends/friend.events.js';

/** Reads of the walls of new friends on other servers. */
export const FRIEND_WALLS_QUEUE = 'friend-walls';

/** By reference: the worker reads both as they are when the job runs. */
export interface FriendWallData {
  /** The person here, in whose name the wall is asked for. */
  actorId: string;
  /** Their new friend on another server. */
  friendId: string;
}

/**
 * A moment first: the friend's server hears of the friendship by an
 * activity, and shows posts for friends only then. Tried again about 30 s,
 * 1, 2 and 4 minutes apart while that server is silent. Gone once done or
 * given up on: one kept would keep a later friendship of the two from
 * being queued.
 */
export const FRIEND_WALLS_JOB_OPTIONS = {
  delay: 3_000,
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: true,
};

/**
 * Has the newest posts of a new friend's wall on another server brought
 * here, so the feed shows them at once, as a new friend's here does: only
 * what they write from then on is sent (FriendWallsProcessor).
 */
@Injectable()
export class FriendWallsJobs {
  private readonly logger = new Logger(FriendWallsJobs.name);

  constructor(
    @InjectQueue(FRIEND_WALLS_QUEUE)
    private readonly queue: Queue<FriendWallData, void, 'wall'>,
    @InjectRepository(Actor) private readonly actors: Repository<Actor>,
  ) {}

  /** Never throws: the friendship stands, and opening the wall brings them too. */
  @OnEvent(FRIEND_EVENTS.accepted, { async: true })
  async accepted({
    fromActorId,
    toActorId,
  }: FriendAcceptedEvent): Promise<void> {
    try {
      const two = await this.actors.findBy({
        id: In([fromActorId, toActorId]),
        type: 'person',
      });
      const here = two.find((actor) => actor.domain === null);
      const friend = two.find((actor) => actor.domain !== null);
      if (!here || !friend) return;
      await this.queue.add(
        'wall',
        { actorId: here.id, friendId: friend.id },
        // Once while one waits. BullMQ refuses ':' in ids.
        { jobId: `wall_${here.id}_${friend.id}` },
      );
    } catch (error) {
      this.logger.error(
        `Queueing the wall of a friend of ${fromActorId} and ${toActorId} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
