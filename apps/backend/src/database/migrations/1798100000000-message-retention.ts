import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * How long a chat keeps its messages. `conversations` gets its retention,
 * in minutes (null: messages are kept, as in every chat made before this);
 * `messages` gets when each expires, set as it is stored, and, on a message
 * that changed the retention, the value it set (0: deleting turned off).
 * A job deletes expired rows (MessageRetentionCleanup), by the partial
 * index.
 */
export class MessageRetention1798100000000 implements MigrationInterface {
  name = 'MessageRetention1798100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "conversations"
        ADD COLUMN "message_retention_minutes" integer,
        ADD CONSTRAINT "conversations_message_retention_minutes_check"
          CHECK ("message_retention_minutes" BETWEEN 10 AND 5256000)
    `);
    await queryRunner.query(`
      ALTER TABLE "messages"
        ADD COLUMN "expires_at" timestamptz,
        ADD COLUMN "retention_minutes" integer,
        ADD CONSTRAINT "messages_retention_minutes_check"
          CHECK ("retention_minutes" = 0 OR "retention_minutes" BETWEEN 10 AND 5256000)
    `);
    await queryRunner.query(`
      CREATE INDEX "messages_expires_at_idx" ON "messages" ("expires_at")
        WHERE "expires_at" IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "messages_expires_at_idx"`);
    await queryRunner.query(`
      ALTER TABLE "messages"
        DROP CONSTRAINT "messages_retention_minutes_check",
        DROP COLUMN "retention_minutes",
        DROP COLUMN "expires_at"
    `);
    await queryRunner.query(`
      ALTER TABLE "conversations"
        DROP CONSTRAINT "conversations_message_retention_minutes_check",
        DROP COLUMN "message_retention_minutes"
    `);
  }
}
