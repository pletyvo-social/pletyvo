import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import {
  PENDING_PHOTOS_QUEUE,
  PENDING_VIDEOS_QUEUE,
  type PendingPostJob,
} from './pending-posts.jobs.js';
import { PendingPosts } from './pending-posts.service.js';

/**
 * Processes pending posts, where the background jobs run (BACKGROUND_JOBS).
 * On shutdown the post in hand is let go, not finished: a conversion
 * outlasts any stop timeout. It is done again from the queue.
 */
@Injectable()
abstract class PendingPostsProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly stopping = new AbortController();

  constructor(
    private readonly pending: PendingPosts,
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
        this.failures.stopped('The processor of uploads', error);
    };
    this.worker.run().then(() => ended(), ended);
  }

  @OnWorkerEvent('closing')
  onClosing(): void {
    this.stopping.abort();
  }

  /** Throws for what may work later, to be tried again. */
  process(job: Job<PendingPostJob, void>): Promise<void> {
    return this.pending.process(job.data.pendingId, this.stopping.signal);
  }
}

@Processor(PENDING_PHOTOS_QUEUE, { concurrency: 2, autorun: false })
export class PendingPhotosProcessor extends PendingPostsProcessor {}

/** One at a time: ffmpeg uses every core for each. */
@Processor(PENDING_VIDEOS_QUEUE, { concurrency: 1, autorun: false })
export class PendingVideosProcessor extends PendingPostsProcessor {}
