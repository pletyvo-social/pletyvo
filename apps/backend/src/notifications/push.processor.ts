import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import {
  PUSH_QUEUE,
  type PushDelivery,
  type PushJob,
  PushSubscriptionsService,
} from './push-subscriptions.service.js';
import { WebPushService } from './web-push.service.js';

/** The log line of each push done with, by its job id (ids only). */
const LINES: Record<PushDelivery, (job: string) => string> = {
  sent: (job) => `Sent ${job}`,
  unneeded: (job) => `Dropped ${job}: read, or gone`,
  ended: (job) =>
    `Dropped ${job} and its subscription: the sign-in ended or the account is disabled`,
  gone: (job) =>
    `Dropped ${job} and its subscription: the browser or the app unsubscribed`,
  refused: (job) => `The push service refused ${job}`,
};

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
  private readonly logger = new Logger(PushProcessor.name);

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

  /** Logs each push done with; one the push service refused, as a warning. */
  async process(job: Job<PushJob>): Promise<void> {
    const outcome = await this.push.deliver(job.data);
    const line = LINES[outcome](String(job.id));
    if (outcome === 'refused') this.logger.warn(line);
    else this.logger.log(line);
  }
}
