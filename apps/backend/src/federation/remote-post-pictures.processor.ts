import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import {
  REMOTE_POST_PICTURES_QUEUE,
  type RemotePostPicturesData,
} from './remote-post-pictures.jobs.js';
import { RemoteWallPosts } from './remote-wall-posts.js';

/**
 * Copies the pictures of posts and comments other Pletyvo servers sent
 * (RemoteWallPosts.copyPictures()), so feeds show them: one post at a time
 * and at most two a second, so no server is asked much at once. Runs only
 * where the background jobs run (BACKGROUND_JOBS), as
 * RemoteActorPicturesProcessor does.
 */
@Processor(REMOTE_POST_PICTURES_QUEUE, {
  concurrency: 1,
  limiter: { max: 2, duration: 1000 },
  autorun: false,
})
export class RemotePostPicturesProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(RemotePostPicturesProcessor.name);

  constructor(
    private readonly wallPosts: RemoteWallPosts,
    @Inject(BACKGROUND_JOBS) private readonly jobs: BackgroundJobsSettings,
    private readonly failures: ConsumerFailures,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    if (!this.jobs.enabled) return;
    // Started by hand, as PushProcessor is: a run ends only when the worker
    // closes on shutdown; any other end restarts the process.
    const ended = (error?: unknown) => {
      if (!this.worker.closing)
        this.failures.stopped('The copier of pictures of remote posts', error);
    };
    this.worker.run().then(() => ended(), ended);
  }

  /** Throws when a picture may still come, to be tried again. */
  async process(job: Job<RemotePostPicturesData, void>): Promise<void> {
    if (await this.wallPosts.copyPictures(job.data))
      throw new Error(`Pictures of post ${job.data.postId} may still come`);
  }

  /** Logs a job the queue gives up on (out of tries), which it then removes. */
  @OnWorkerEvent('failed')
  onFailed(
    job: Job<RemotePostPicturesData, void> | undefined,
    error: Error,
  ): void {
    if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
    this.logger.warn(`Gave up on ${job.id}: ${error.message}`);
  }
}
