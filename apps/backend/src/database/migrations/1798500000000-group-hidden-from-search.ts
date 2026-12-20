import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `groups.hidden_from_search`: whether the group stays out of group search,
 * the topic lists and post search (for anyone but its members). Its page,
 * address and invitations work as before. Off unless its admins turn it on.
 */
export class GroupHiddenFromSearch1798500000000 implements MigrationInterface {
  name = 'GroupHiddenFromSearch1798500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "groups"
        ADD COLUMN "hidden_from_search" boolean NOT NULL DEFAULT false
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "groups" DROP COLUMN "hidden_from_search"
    `);
  }
}
