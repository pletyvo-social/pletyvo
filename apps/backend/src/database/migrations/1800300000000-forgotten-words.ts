import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What someone here wrote in a group of another server, kept while its copy
 * is forgotten (`posts.forgotten_source`): it comes back with their words,
 * never with that server's.
 */
export class ForgottenWords1800300000000 implements MigrationInterface {
  name = 'ForgottenWords1800300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "posts" ADD COLUMN "forgotten_source" text
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "posts" DROP COLUMN "forgotten_source"
    `);
  }
}
