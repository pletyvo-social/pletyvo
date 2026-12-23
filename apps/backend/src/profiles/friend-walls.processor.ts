import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import type { FriendWall } from '../federation/federation-outbox.js';
import { FRIEND_WALLS_QUEUE } from './friend-walls.jobs.js';
import { RemotePeopleService } from './remote-people.service.js';

/**
 * Brings the newest posts of a new friend's wall here
 * (RemotePeopleService.bringWall()), one wall at a time and at most one a
 * second, so no server is asked much at once. Runs only where the
 * background jobs run (BACKGROUND_JOBS), as RemoteActorPicturesProcessor
 * does.
 */
@Processor(FRIEND_WALLS_QUEUE, {
  concurrency: 1,
  limiter: { max: 1, duration: 1000 },
  autorun: false,
})
export class FriendWallsProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(FriendWallsProcessor.name);

  constructor(
    private readonly people: RemotePeopleService,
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
        this.failures.stopped('The reader of new friends’ walls', error);
    };
    this.worker.run().then(() => ended(), ended);
  }

  /** Throws while some of the wall may still come, to be tried again. */
  async process({ data }: Job<FriendWall, void>): Promise<void> {
    if (await this.people.bringWall(data.actorId, data.friendId))
      throw new Error(`The wall of ${data.friendId} may still come`);
  }

  /** Logs a job the queue gives up on (out of tries), which it then removes. */
  @OnWorkerEvent('failed')
  onFailed(job: Job<FriendWall, void> | undefined, error: Error): void {
    if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
    this.logger.warn(`Gave up on ${job.id}: ${error.message}`);
  }
}
