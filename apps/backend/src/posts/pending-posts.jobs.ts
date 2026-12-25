import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { isVideoPath } from '../media/uploads.schemas.js';
import type { PendingPost } from './pending-post.entity.js';

/**
 * Pending posts to process. Those with a video wait in a queue of their
 * own: converting one can take as long as it plays, and photos don't wait
 * for it.
 */
export const PENDING_PHOTOS_QUEUE = 'pending-posts-photos';
export const PENDING_VIDEOS_QUEUE = 'pending-posts-videos';

/** Times the worker starts on a pending post before it gives up. */
export const MAX_ATTEMPTS = 6;

/** By reference: the worker reads the post as it is when the job runs. */
export interface PendingPostJob {
  pendingId: string;
}

/**
 * Tried again about 15 s, 30 s, 1, 2 and 4 minutes apart. Gone once done or
 * given up on: a job's id is the post's, and one kept would keep the post
 * from being queued again (PendingPosts.requeue()).
 */
export const PENDING_POST_JOB_OPTIONS = {
  attempts: MAX_ATTEMPTS,
  backoff: { type: 'exponential', delay: 15_000 },
  removeOnComplete: true,
  removeOnFail: true,
};

/** Queues pending posts for the worker (PendingPhotosProcessor, PendingVideosProcessor). */
@Injectable()
export class PendingPostsJobs {
  private readonly logger = new Logger(PendingPostsJobs.name);

  constructor(
    @InjectQueue(PENDING_PHOTOS_QUEUE)
    private readonly photos: Queue<PendingPostJob, void, 'process'>,
    @InjectQueue(PENDING_VIDEOS_QUEUE)
    private readonly videos: Queue<PendingPostJob, void, 'process'>,
  ) {}

  /**
   * Queued once, however often it is asked for. Never throws: the post is
   * stored by then, and `PendingPosts.requeue()` queues it later.
   */
  async add({ id, files }: Pick<PendingPost, 'id' | 'files'>): Promise<void> {
    const queue = files.some(({ path }) => isVideoPath(path))
      ? this.videos
      : this.photos;
    try {
      // BullMQ refuses ':' in ids.
      await queue.add('process', { pendingId: id }, { jobId: `post_${id}` });
    } catch (error) {
      this.logger.error(
        `Queueing pending post ${id} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
