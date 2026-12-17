import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
} from '../common/background-jobs.js';
import {
  PUSH_QUEUE,
  type PushJob,
  PushSubscriptionsService,
} from './push-subscriptions.service.js';
import { WebPushService } from './web-push.service.js';

/**
 * Sends queued pushes; a push service that's busy or down gets the job
 * again later. Runs only where push is on: an instance without VAPID keys
 * takes no jobs it couldn't send. And only where the background jobs run
 * (BACKGROUND_JOBS): elsewhere pushes are only queued, for a worker to send.
 */
@Processor(PUSH_QUEUE, { concurrency: 10, autorun: false })
export class PushProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger('Notifications');

  constructor(
    private readonly push: PushSubscriptionsService,
    private readonly webPush: WebPushService,
    @Inject(BACKGROUND_JOBS) private readonly jobs: BackgroundJobsSettings,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    if (!this.webPush.enabled || !this.jobs.enabled) return;
    // Started by hand, so nothing else catches a failed run: unhandled, it
    // would end the process. Logged, not emitted as the worker's 'error':
    // that event has no listener here and would only reach console.error.
    this.worker
      .run()
      .catch((error: unknown) =>
        this.logger.error(
          'The push worker stopped',
          error instanceof Error ? error.stack : String(error),
        ),
      );
  }

  async process(job: Job<PushJob>): Promise<void> {
    await this.push.deliver(job.data);
  }
}
