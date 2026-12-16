import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Clock } from '../common/clock.js';
import { OpaqueFiles } from '../media/opaque-files.js';
import { UNCLAIMED_ATTACHMENT_TTL_MS } from './conversation-options.js';
import { MessageAttachment } from './message-attachment.entity.js';

/** Rows deleted per transaction. */
const BATCH = 100;

/**
 * Every hour, deletes encrypted files uploaded more than a day ago that no
 * message took: a send that was given up, or never made.
 *
 * A message takes a file with an `UPDATE … WHERE message_id IS NULL`
 * (`ConversationsService.send`). Here rows are locked first (FOR UPDATE
 * SKIP LOCKED: one being taken is skipped) and deleted only if still
 * untaken, so a file is never deleted from under a message; a send that
 * comes after finds no row and is refused. Safe on several instances at
 * once.
 */
@Injectable()
export class AttachmentsCleanup {
  private readonly logger = new Logger(AttachmentsCleanup.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly files: OpaqueFiles,
    private readonly clock: Clock,
  ) {}

  @Cron('37 * * * *', { name: 'attachments-cleanup' })
  async run(): Promise<number> {
    const cutoff = new Date(this.clock.now() - UNCLAIMED_ATTACHMENT_TTL_MS);
    let deleted = 0;
    for (;;) {
      const { candidates, rows } = await this.db.transaction(
        async (manager) => {
          const locked = await manager
            .createQueryBuilder(MessageAttachment, 'attachment')
            .select('attachment.id')
            .where('attachment.messageId IS NULL')
            .andWhere('attachment.createdAt < :cutoff', { cutoff })
            .orderBy('attachment.createdAt')
            .limit(BATCH)
            .setLock('pessimistic_write')
            .setOnLocked('skip_locked')
            .getMany();
          if (locked.length === 0) return { candidates: 0, rows: [] };
          const { raw } = await manager
            .createQueryBuilder()
            .delete()
            .from(MessageAttachment)
            .where('id IN (:...ids)', { ids: locked.map((row) => row.id) })
            .andWhere('message_id IS NULL')
            .returning('storage_key')
            .execute();
          return {
            candidates: locked.length,
            rows: raw as { storage_key: string | null }[],
          };
        },
      );
      if (candidates === 0) break;
      // After the commit: a file is never gone while its row is still there.
      // A failure leaves ciphertext nothing links to, never a link to nothing.
      await this.files
        .delete(rows.flatMap((row) => row.storage_key ?? []))
        .catch((error: unknown) => {
          this.logger.error(
            'Deleting the files of unused uploads failed',
            error instanceof Error ? error.stack : String(error),
          );
        });
      deleted += rows.length;
      if (candidates < BATCH) break;
    }
    if (deleted > 0)
      this.logger.log({ message: 'Unused message files deleted', deleted });
    return deleted;
  }
}
