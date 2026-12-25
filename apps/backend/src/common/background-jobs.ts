import { inspect } from 'node:util';
import {
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import type { Env } from '../config/env.schema.js';

/**
 * Whether this instance does the background work (BACKGROUND_JOBS): the
 * outbox's relay (DatabaseOutboxModule), federation's queue
 * (FederationService), the Web Push sender (PushProcessor), the mail
 * sender (SignupCodeProcessor), the copiers of remote pictures
 * (RemoteActorPicturesProcessor, with its backfill, and
 * RemotePostPicturesProcessor), the reader of new friends' walls
 * (FriendWallsProcessor), the processors of uploaded photos and videos
 * (PendingPhotosProcessor, PendingVideosProcessor) and the scheduled
 * cleanups (ScheduledJobsSwitch). Off, it answers HTTP only and
 * still records that work (outbox messages, queued activities and pushes)
 * for a worker, an instance with it on, to do. Tests replace it:
 * `.overrideProvider(BACKGROUND_JOBS).useValue({ enabled: false })`.
 */
export interface BackgroundJobsSettings {
  enabled: boolean;
}

export const BACKGROUND_JOBS = Symbol('BACKGROUND_JOBS');

/**
 * Stops every `@Cron()` job when background jobs are off, all in one place
 * so a new job is covered without a check of its own, and says in one log
 * line which way this instance runs. The scheduler starts its jobs in its
 * own `onApplicationBootstrap()`: its module is global, and Nest runs the
 * hooks of global modules before the others', so this one finds them
 * started and stops them before the first can fire.
 */
@Injectable()
export class ScheduledJobsSwitch implements OnApplicationBootstrap {
  private readonly logger = new Logger('BackgroundJobs');

  constructor(
    @Inject(BACKGROUND_JOBS) private readonly settings: BackgroundJobsSettings,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  onApplicationBootstrap(): void {
    if (this.settings.enabled) {
      this.logger.log(
        'Background jobs on: this instance runs the outbox relay, the federation queue, Web Push, the mail sender, the copies of remote pictures, the processing of uploads and the cleanups',
      );
      return;
    }
    for (const job of this.scheduler.getCronJobs().values()) void job.stop();
    this.logger.log(
      'Background jobs off (BACKGROUND_JOBS=false): this instance answers HTTP only, a worker does the rest',
    );
  }
}

/** How long ConsumerFailures lets the shutdown take before it ends the process. */
const SHUTDOWN_DEADLINE_MS = 30_000;

/**
 * What happens when a background consumer (federation's queue, the push
 * sender) stops for good while the instance is not shutting down. They ride
 * out Redis outages by themselves once running, so this is one they can't
 * come back from, such as Redis unreachable when they start. Left as is,
 * the instance would keep answering requests, healthy, while that work
 * stalls; so the process ends, shutting down as on SIGTERM (within 30 s),
 * and Docker or systemd starts it again (`restart: unless-stopped`,
 * `Restart=always`).
 */
@Injectable()
export class ConsumerFailures {
  private readonly logger = new Logger('BackgroundJobs');

  stopped(consumer: string, error?: unknown): void {
    this.logger.fatal(
      `${consumer} stopped: ending the process, to be started again`,
      error instanceof Error
        ? error.stack
        : error === undefined
          ? undefined
          : inspect(error),
    );
    // A shutdown that can't finish (one that waits on Redis, unreachable)
    // still ends the process, as Docker's and systemd's stop timeouts would.
    setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS).unref();
    process.kill(process.pid, 'SIGTERM');
  }
}

@Module({
  providers: [
    {
      provide: BACKGROUND_JOBS,
      inject: [ConfigService],
      useFactory: (
        config: ConfigService<Env, true>,
      ): BackgroundJobsSettings => ({
        enabled: config.get('BACKGROUND_JOBS', { infer: true }),
      }),
    },
    ScheduledJobsSwitch,
    ConsumerFailures,
  ],
  exports: [BACKGROUND_JOBS, ConsumerFailures],
})
export class BackgroundJobsModule {}
