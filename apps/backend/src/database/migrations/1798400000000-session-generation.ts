import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * users.session_generation: raised when an administrator blocks or bans
 * the person. Every token carries the value it was issued under (`gen`), and
 * one from an older generation is refused, also once the block or ban is
 * lifted: those sign-ins stay ended. Tokens issued before this migration
 * carry none, which counts as 0.
 */
export class SessionGeneration1798400000000 implements MigrationInterface {
  name = 'SessionGeneration1798400000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "session_generation" integer NOT NULL DEFAULT 0`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "session_generation"`);
  }
}
