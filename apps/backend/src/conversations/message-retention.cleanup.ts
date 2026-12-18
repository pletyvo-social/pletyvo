import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Clock } from '../common/clock.js';
import { OpaqueFiles } from '../media/opaque-files.js';
import { MessageAttachment } from './message-attachment.entity.js';
import { Message } from './message.entity.js';

/** Messages deleted per transaction. */
const BATCH = 100;

/**
 * Every minute, deletes for good the messages whose time is up
 * (`expires_at`, set from their conversation's retention when they were
 * stored): the row, deleted ones and undelivered ones too, and its files.
 * The shortest retention is ten minutes; devices stop showing a message
 * at its `expiresAt` themselves.
 *
 * Whose newest message it was points at the newest one left, so the
 * list keeps its order, times and unread counts right.
 *
 * Rows are locked first (FOR UPDATE SKIP LOCKED: what another instance
 * is deleting is skipped), so several instances at once share the work
 * and never delete a file twice. A file goes after its row's deletion is
 * committed: a failure leaves ciphertext nothing links to, never a link
 * to nothing.
 */
@Injectable()
export class MessageRetentionCleanup {
  private readonly logger = new Logger(MessageRetentionCleanup.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly files: OpaqueFiles,
    private readonly clock: Clock,
  ) {}

  @Cron('* * * * *', { name: 'message-retention-cleanup' })
  async run(): Promise<number> {
    const now = new Date(this.clock.now());
    let deleted = 0;
    for (;;) {
      const { count, storageKeys } = await this.db.transaction(
        async (manager) => {
          const locked = await manager
            .createQueryBuilder(Message, 'message')
            .select('message.id')
            .where('message.expiresAt <= :now', { now })
            .orderBy('message.expiresAt')
            .limit(BATCH)
            .setLock('pessimistic_write')
            .setOnLocked('skip_locked')
            .getMany();
          if (locked.length === 0) return { count: 0, storageKeys: [] };
          const ids = locked.map((row) => row.id);
          // Read before the messages go: their files' rows go with them.
          const { raw } = await manager
            .createQueryBuilder()
            .delete()
            .from(MessageAttachment)
            .where('message_id IN (:...ids)', { ids })
            .returning('storage_key')
            .execute();
          await manager
            .createQueryBuilder()
            .delete()
            .from(Message)
            .where('id IN (:...ids)', { ids })
            .execute();
          // Whose newest message went: the newest left that they see (their
          // own, or one delivered), still in time; none if there is none.
          await manager.query(
            `UPDATE conversation_participants p
                SET last_message_id = (
                  SELECT m.id FROM messages m
                   WHERE m.conversation_id = p.conversation_id
                     AND (m.sender_actor_id = p.actor_id OR NOT m.undelivered)
                     AND (m.expires_at IS NULL OR m.expires_at > $2)
                   ORDER BY m.id DESC
                   LIMIT 1)
              WHERE p.last_message_id = ANY($1::uuid[])`,
            [ids, now],
          );
          return {
            count: ids.length,
            storageKeys: (raw as { storage_key: string | null }[]).flatMap(
              (row) => row.storage_key ?? [],
            ),
          };
        },
      );
      if (count === 0) break;
      await this.files.delete(storageKeys).catch((error: unknown) => {
        this.logger.error(
          'Deleting the files of expired messages failed',
          error instanceof Error ? error.stack : String(error),
        );
      });
      deleted += count;
      if (count < BATCH) break;
    }
    if (deleted > 0)
      this.logger.log({ message: 'Expired messages deleted', deleted });
    return deleted;
  }
}
