import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * actors.verified: a local person this server's administrators vouch for.
 * Nothing in the app sets it yet: an administrator sets it in the database.
 * Remote actors stay false, since ActivityPub carries no verified status
 * that another server could trust.
 */
export class ActorVerified1796910000000 implements MigrationInterface {
  name = 'ActorVerified1796910000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "actors"
        ADD COLUMN "verified" boolean NOT NULL DEFAULT false,
        ADD CONSTRAINT "actors_verified_check"
          CHECK (NOT "verified" OR ("domain" IS NULL AND "type" = 'person'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "actors"
        DROP CONSTRAINT "actors_verified_check",
        DROP COLUMN "verified"
    `);
  }
}
