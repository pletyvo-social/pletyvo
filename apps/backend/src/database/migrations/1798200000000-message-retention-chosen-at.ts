import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When a chat's retention was chosen (null: never, it is a server's
 * default). Two servers keep a copy of a chat each: the newest choice wins
 * on both, whatever order the messages that tell of it come in.
 */
export class MessageRetentionChosenAt1798200000000 implements MigrationInterface {
  name = 'MessageRetentionChosenAt1798200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "conversations"
        ADD COLUMN "message_retention_chosen_at" timestamptz
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "conversations" DROP COLUMN "message_retention_chosen_at"
    `);
  }
}
