import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
  ConsumerFailures,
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
  constructor(
    private readonly push: PushSubscriptionsService,
    private readonly webPush: WebPushService,
    @Inject(BACKGROUND_JOBS) private readonly jobs: BackgroundJobsSettings,
    private readonly failures: ConsumerFailures,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    if (!this.webPush.enabled || !this.jobs.enabled) return;
    // Started by hand, so nothing else catches a failed run: unhandled, it
    // would end the process abruptly. A run ends only when the worker
    // closes on shutdown; any other end is a failure the process is
    // restarted for, after a clean shutdown (ConsumerFailures).
    const ended = (error?: unknown) => {
      if (!this.worker.closing) this.failures.stopped('The push sender', error);
    };
    this.worker.run().then(() => ended(), ended);
  }

  async process(job: Job<PushJob>): Promise<void> {
    await this.push.deliver(job.data);
  }
}
