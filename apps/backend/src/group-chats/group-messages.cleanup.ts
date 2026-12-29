import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Clock } from '../common/clock.js';
import { GroupFilesElsewhere } from './group-files-elsewhere.service.js';
import { GroupFiles } from './group-files.service.js';

/** Messages deleted per statement. */
const BATCH = 500;
/** A key nobody has written under yet may be about to be used. */
const KEY_GRACE_MS = 86_400_000;

/**
 * Deletes for good what group chats need no more: every minute the
 * messages and lines whose time is up (`expires_at`) and files nobody may
 * have any more (`GroupFiles.sweep`), every hour the chat keys nothing is
 * encrypted with. Rows another instance is deleting are skipped.
 */
@Injectable()
export class GroupMessagesCleanup {
  private readonly logger = new Logger(GroupMessagesCleanup.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly clock: Clock,
    private readonly files: GroupFiles,
    private readonly filesElsewhere: GroupFilesElsewhere,
  ) {}

  @Cron('* * * * *', { name: 'group-messages-cleanup' })
  async run(): Promise<number> {
    let deleted = 0;
    for (;;) {
      const [, count] = await this.db.query<[unknown[], number]>(
        `WITH expired AS (
           SELECT id FROM group_chat_messages WHERE expires_at <= $1
            ORDER BY expires_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED),
         released AS (
           UPDATE group_chat_attachments SET message_id = NULL, chat_id = NULL
            WHERE message_id IN (SELECT id FROM expired))
         DELETE FROM group_chat_messages WHERE id IN (SELECT id FROM expired)`,
        [new Date(this.clock.now())],
      );
      deleted += count;
      if (count < BATCH) break;
    }
    await this.files.sweep();
    await this.filesElsewhere.sweep();
    if (deleted > 0)
      this.logger.log({ message: 'Expired group messages deleted', deleted });
    return deleted;
  }

  /**
   * Of every chat, also one where no message ever expires. The keys for the
   * members there are now stay, and the one the latest name is kept under.
   */
  @Cron('53 * * * *', { name: 'group-keys-cleanup' })
  async dropKeys(): Promise<number> {
    const [, deleted] = await this.db.query<[unknown[], number]>(
      `WITH unused AS (
         SELECT k.id FROM group_chat_keys k JOIN group_chats c ON c.id = k.chat_id
          WHERE k.roster < c.roster AND k.created_at < $1
            AND NOT EXISTS (SELECT 1 FROM group_chat_messages g WHERE g.key_id = k.id)
            AND NOT EXISTS (SELECT 1 FROM group_chat_reactions r WHERE r.key_id = k.id)
            AND k.id IS DISTINCT FROM (
              SELECT n.id FROM group_chat_keys n JOIN group_chat_profiles p ON p.key_id = n.id
               WHERE n.chat_id = c.id ORDER BY p.number DESC, n.created_at DESC, n.id DESC LIMIT 1)
            FOR UPDATE OF k SKIP LOCKED)
       DELETE FROM group_chat_keys WHERE id IN (SELECT id FROM unused)`,
      [new Date(this.clock.now() - KEY_GRACE_MS)],
    );
    if (deleted > 0)
      this.logger.log({ message: 'Unused group chat keys deleted', deleted });
    return deleted;
  }
}
