import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Clock } from '../common/clock.js';

/** Read notifications older than this are deleted. */
const READ_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/** The most notifications a person keeps; older ones beyond it are deleted. */
const KEPT_PER_PERSON = 500;

/**
 * Once a day keeps the lists light: deletes read notifications older than
 * 90 days (opened, or under the "read up to" marker), and everything past
 * each person's latest 500. Also drops the push subscriptions of sign-ins
 * that have ended (sending skips them already). Safe to run on every
 * instance at once: it only deletes.
 */
@Injectable()
export class NotificationsCleanup {
  private readonly logger = new Logger(NotificationsCleanup.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly clock: Clock,
  ) {}

  @Cron('41 4 * * *', { name: 'notifications-cleanup' })
  async run(): Promise<void> {
    const cutoff = new Date(this.clock.now() - READ_TTL_MS);
    const [{ deleted: old }] = await this.db.query<{ deleted: number }[]>(
      `WITH deleted AS (
         DELETE FROM notifications n
         USING users u
         LEFT JOIN notification_settings s ON s.user_id = u.id
         WHERE u.id = n.recipient_user_id
           AND n.created_at < $1
           AND (n.read_at IS NOT NULL OR n.id <= s.read_upto)
         RETURNING 1
       )
       SELECT count(*)::int AS deleted FROM deleted`,
      [cutoff],
    );
    const [{ deleted: extra }] = await this.db.query<{ deleted: number }[]>(
      `WITH deleted AS (
         DELETE FROM notifications WHERE id IN (
           SELECT id FROM (
             SELECT id, row_number() OVER (PARTITION BY recipient_user_id ORDER BY id DESC) AS place
             FROM notifications
           ) ranked
           WHERE place > $1
         )
         RETURNING 1
       )
       SELECT count(*)::int AS deleted FROM deleted`,
      [KEPT_PER_PERSON],
    );
    const [{ deleted: subscriptions }] = await this.db.query<
      { deleted: number }[]
    >(
      `WITH deleted AS (
         DELETE FROM push_subscriptions p
         WHERE NOT EXISTS (
           SELECT 1 FROM refresh_tokens t
           WHERE t.family_id = p.session_family_id AND t.family_expires_at > $1
             AND t.used_at IS NULL AND t.expires_at > $1
             AND NOT EXISTS (
               SELECT 1 FROM refresh_token_family_revocations r WHERE r.family_id = t.family_id
             )
         )
         RETURNING 1
       )
       SELECT count(*)::int AS deleted FROM deleted`,
      [new Date(this.clock.now())],
    );
    this.logger.log('Old notifications deleted', {
      old,
      extra,
      subscriptions,
    });
  }
}
