import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
} from '../common/background-jobs.js';
import { RemoteActorPicturesJobs } from './remote-actor-pictures.jobs.js';

/** People queued per statement. */
const BATCH = 500;

/**
 * People of other servers stored before this server read their pictures
 * (or whose document was never read): at start, where the background jobs
 * run, those someone here follows or is followed by (friends, requests,
 * follows) get their document read again, which copies their avatar.
 * Others get theirs on their next contact. Running it again is harmless:
 * once read, nobody is chosen.
 */
@Injectable()
export class RemoteActorPicturesBackfill implements OnApplicationBootstrap {
  private readonly logger = new Logger(RemoteActorPicturesBackfill.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly jobs: RemoteActorPicturesJobs,
    @Inject(BACKGROUND_JOBS)
    private readonly settings: BackgroundJobsSettings,
  ) {}

  /** Not awaited: the instance answers meanwhile. */
  onApplicationBootstrap(): void {
    if (!this.settings.enabled) return;
    this.queueUnread().catch((error: unknown) =>
      this.logger.error(
        'Queueing the documents of remote people failed',
        error instanceof Error ? error.stack : String(error),
      ),
    );
  }

  /** Queues the people chosen; how many. */
  async queueUnread(): Promise<number> {
    let after = '00000000-0000-0000-0000-000000000000';
    let queued = 0;
    for (;;) {
      const rows = await this.db.query<{ id: string }[]>(
        `SELECT a.id FROM actors a
          WHERE a.domain IS NOT NULL AND a.type = 'person'
            AND a.document_read_at IS NULL AND a.id > $1
            AND (EXISTS (SELECT 1 FROM follows f
                           JOIN actors l ON l.id = f.followed_actor_id
                          WHERE f.follower_actor_id = a.id AND l.domain IS NULL)
              OR EXISTS (SELECT 1 FROM follows f
                           JOIN actors l ON l.id = f.follower_actor_id
                          WHERE f.followed_actor_id = a.id AND l.domain IS NULL))
          ORDER BY a.id LIMIT $2`,
        [after, BATCH],
      );
      if (rows.length === 0) break;
      await this.jobs.documents(rows.map((row) => row.id));
      queued += rows.length;
      after = rows[rows.length - 1].id;
    }
    if (queued > 0)
      this.logger.log(`Queued the documents of ${queued} remote people`);
    return queued;
  }
}
