import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { OnOutboxMessage } from '@nestjs/outbox';
import type { Queue } from 'bullmq';
import {
  consumer,
  FRIEND_WALL_TOPIC,
  type FriendWall,
} from '../federation/federation-outbox.js';

/** Reads of the walls of new friends on other servers. */
export const FRIEND_WALLS_QUEUE = 'friend-walls';

/**
 * When the wall is read. A moment first: the friend's server hears of the
 * friendship by an activity, and shows posts for friends only then. Once
 * more later: when that activity took longer, the first read got only what
 * everyone sees, and nothing tells the two apart.
 */
const READS = [
  { name: 'soon', delay: 3_000 },
  { name: 'later', delay: 10 * 60_000 },
];

/**
 * Tried again from 30 s to 32 minutes apart, an hour in all, while that
 * server is silent or some of the wall may still come. Gone once done or
 * given up on: one kept would keep a later friendship of the two from
 * being queued.
 */
export const FRIEND_WALLS_JOB_OPTIONS = {
  attempts: 8,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: true,
};

/**
 * Has the newest posts of a new friend's wall on another server brought
 * here, so the feed shows them at once, as a new friend's here does: only
 * what they write from then on is sent (FriendWallsProcessor). Recorded in
 * the outbox with the friendship (`friendWall()`), so a friendship is never
 * made without it, though the process stops or Redis is down right after.
 */
@Injectable()
export class FriendWallsJobs {
  constructor(
    @InjectQueue(FRIEND_WALLS_QUEUE)
    private readonly queue: Queue<FriendWall, void, 'wall'>,
  ) {}

  /** A failure is thrown: the outbox tries again. */
  @OnOutboxMessage(FRIEND_WALL_TOPIC, consumer('FriendWallsJobs'))
  async queued({ actorId, friendId }: FriendWall): Promise<void> {
    await this.queue.addBulk(
      READS.map(({ name, delay }) => ({
        name: 'wall' as const,
        data: { actorId, friendId },
        // Once while one waits. BullMQ refuses ':' in ids.
        opts: { delay, jobId: `wall_${actorId}_${friendId}_${name}` },
      })),
    );
  }
}
