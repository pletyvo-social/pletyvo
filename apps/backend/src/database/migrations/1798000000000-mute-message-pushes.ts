import type { MigrationInterface, QueryRunner } from 'typeorm';

const NOTIFICATIONS = `'friend_request', 'friend_accepted', 'comment', 'reply', 'like', 'repost', 'mention', 'wall_post', 'group_invite', 'group_join_request', 'group_join_approved'`;

/**
 * A person can turn off the pushes of new encrypted messages: `message` in
 * `notification_settings.muted_types`, beside the types of notifications.
 */
export class MuteMessagePushes1798000000000 implements MigrationInterface {
  name = 'MuteMessagePushes1798000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "notification_settings"
        DROP CONSTRAINT "notification_settings_muted_types_check",
        ADD CONSTRAINT "notification_settings_muted_types_check"
          CHECK ("muted_types" <@ ARRAY[${NOTIFICATIONS}, 'message']::text[])
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The narrower rule has no `message`: it is taken out of who set it.
    await queryRunner.query(`
      UPDATE "notification_settings"
      SET "muted_types" = array_remove("muted_types", 'message')
      WHERE 'message' = ANY ("muted_types")
    `);
    await queryRunner.query(`
      ALTER TABLE "notification_settings"
        DROP CONSTRAINT "notification_settings_muted_types_check",
        ADD CONSTRAINT "notification_settings_muted_types_check"
          CHECK ("muted_types" <@ ARRAY[${NOTIFICATIONS}]::text[])
    `);
  }
}
