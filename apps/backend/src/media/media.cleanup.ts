import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Clock } from '../common/clock.js';
import { UNATTACHED_TTL_MS } from './media-options.js';
import { Media } from './media.entity.js';
import { MediaStorage } from './media-storage.js';

/** Rows deleted per transaction. */
const BATCH = 100;

/**
 * Attached nowhere: no live post or comment or album shows it, no profile
 * or group (here, or a copy of one elsewhere) has it as avatar or cover. A deleted post's row in post_media
 * doesn't count: deletePost() removes those, but an older version left
 * the rows of a deleted post's comments behind, and those go with their
 * pictures (ON DELETE CASCADE).
 */
const UNATTACHED = `
  NOT EXISTS (
    SELECT 1 FROM "post_media" "pm"
    JOIN "posts" "p" ON "p"."id" = "pm"."post_id"
    WHERE "pm"."media_id" = "media"."id" AND "p"."deleted_at" IS NULL
  )
  AND NOT EXISTS (SELECT 1 FROM stickers s WHERE s.media_id = "media"."id")
  AND NOT EXISTS (SELECT 1 FROM "album_photos" "ap" WHERE "ap"."media_id" = "media"."id")
  AND NOT EXISTS (SELECT 1 FROM "profile_appearance" "pa" WHERE "pa"."avatar_media_id" = "media"."id")
  AND NOT EXISTS (SELECT 1 FROM "profile_appearance" "pa" WHERE "pa"."cover_media_id" = "media"."id")
  AND NOT EXISTS (SELECT 1 FROM "remote_groups" "rg" WHERE "rg"."avatar_media_id" = "media"."id" OR "rg"."cover_media_id" = "media"."id")`;

/**
 * Every hour, deletes uploads older than a day that are attached nowhere:
 * ones never used, and ones a deleted post or album or a new avatar left
 * behind.
 *
 * Attaching locks the picture (`MediaService.claim`, FOR SHARE, or FOR NO
 * KEY UPDATE when it goes into an album). Here rows are locked first (FOR
 * UPDATE SKIP LOCKED: one being attached is skipped), then checked again in
 * a later statement, which sees every attachment committed meanwhile. So a picture is never deleted from under a post or
 * profile. Safe on several instances at once.
 */
@Injectable()
export class MediaCleanup {
  private readonly logger = new Logger(MediaCleanup.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly storage: MediaStorage,
    private readonly clock: Clock,
  ) {}

  @Cron('23 * * * *', { name: 'media-cleanup' })
  async run(): Promise<number> {
    const cutoff = new Date(this.clock.now() - UNATTACHED_TTL_MS);
    let deleted = 0;
    for (;;) {
      const { candidates, storageKeys } = await this.db.transaction(
        async (manager) => {
          const locked = await manager
            .createQueryBuilder(Media, 'media')
            .select('media.id')
            .where('media.storageKey IS NOT NULL')
            .andWhere('media.createdAt < :cutoff', { cutoff })
            .andWhere(UNATTACHED)
            .orderBy('media.createdAt')
            .limit(BATCH)
            .setLock('pessimistic_write')
            .setOnLocked('skip_locked')
            .getMany();
          if (locked.length === 0) return { candidates: 0, storageKeys: [] };
          const { raw } = await manager
            .createQueryBuilder()
            .delete()
            .from(Media, 'media')
            .where('id IN (:...ids)', { ids: locked.map((row) => row.id) })
            .andWhere(UNATTACHED)
            .returning('storage_key')
            .execute();
          return {
            candidates: locked.length,
            storageKeys: (raw as { storage_key: string }[]).map(
              (row) => row.storage_key,
            ),
          };
        },
      );
      if (candidates === 0) break;
      // After the commit: a file is never gone while its row is still there.
      // A failure leaves files nobody links to, never a link to nothing.
      await this.storage.delete(storageKeys).catch((error: unknown) => {
        this.logger.error(
          'Deleting the files of unattached media failed',
          error instanceof Error ? error.stack : String(error),
        );
      });
      deleted += storageKeys.length;
      if (candidates < BATCH) break;
    }
    if (deleted > 0)
      this.logger.log({ message: 'Unattached media deleted', deleted });
    return deleted;
  }
}
