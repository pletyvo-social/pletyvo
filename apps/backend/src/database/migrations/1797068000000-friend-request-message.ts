import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * follows.message: a few words sent with a friend request, shown to the
 * person asked. Only a request waiting for an answer has one: accepting
 * writes the follows anew, without it.
 */
export class FriendRequestMessage1797068000000 implements MigrationInterface {
  name = 'FriendRequestMessage1797068000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "follows"
        ADD COLUMN "message" text,
        ADD CONSTRAINT "follows_message_check"
          CHECK ("message" IS NULL OR char_length("message") BETWEEN 1 AND 300)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "follows"
        DROP CONSTRAINT "follows_message_check",
        DROP COLUMN "message"
    `);
  }
}
