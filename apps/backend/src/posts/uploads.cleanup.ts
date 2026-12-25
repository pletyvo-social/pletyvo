import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { Clock } from '../common/clock.js';
import type { Env } from '../config/env.schema.js';
import { UploadsService } from '../media/uploads.service.js';
import { PendingPost } from './pending-post.entity.js';

/** How long an upload waits for its post to be sent. */
const UNSENT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Every hour, deletes files uploaded over a day ago for a post that was
 * never sent. Only from a local disk, and only when LOCAL_UPLOADS_CLEANUP
 * says so; a bucket has lifecycle rules. The files of a post still waiting
 * stay, however old. Safe on several instances at once.
 */
@Injectable()
export class UploadsCleanup {
  private readonly logger = new Logger(UploadsCleanup.name);
  private readonly enabled: boolean;

  constructor(
    @InjectRepository(PendingPost)
    private readonly pending: Repository<PendingPost>,
    private readonly uploads: UploadsService,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.enabled =
      config.get('MEDIA_STORAGE', { infer: true }) === 'local' &&
      config.get('LOCAL_UPLOADS_CLEANUP', { infer: true });
  }

  @Cron('13 * * * *', { name: 'uploads-cleanup' })
  async run(): Promise<number> {
    if (!this.enabled) return 0;
    const cutoff = new Date(this.clock.now() - UNSENT_TTL_MS);
    let deleted = 0;
    for await (const paths of this.uploads.writtenBefore(cutoff)) {
      const waiting: { path: string }[] = await this.pending.query(
        `SELECT file->>'path' AS path
           FROM pending_posts, jsonb_array_elements(files) AS file
          WHERE file->>'path' = ANY($1)`,
        [paths],
      );
      const kept = new Set(waiting.map(({ path }) => path));
      const unsent = paths.filter((path) => !kept.has(path));
      await this.uploads.discard(unsent);
      deleted += unsent.length;
    }
    if (deleted > 0)
      this.logger.log({ message: 'Unsent uploads deleted', deleted });
    return deleted;
  }
}
