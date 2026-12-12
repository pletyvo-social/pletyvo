import { Processor, WorkerHost } from '@nestjs/bullmq';
import { type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  PUSH_QUEUE,
  type PushJob,
  PushSubscriptionsService,
} from './push-subscriptions.service.js';
import { WebPushService } from './web-push.service.js';

/**
 * Sends queued pushes; a push service that's busy or down gets the job
 * again later. Runs only where push is on: an instance without VAPID keys
 * takes no jobs it couldn't send.
 */
@Processor(PUSH_QUEUE, { concurrency: 10, autorun: false })
export class PushProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  constructor(
    private readonly push: PushSubscriptionsService,
    private readonly webPush: WebPushService,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    if (this.webPush.enabled) void this.worker.run();
  }

  async process(job: Job<PushJob>): Promise<void> {
    await this.push.deliver(job.data);
  }
}
