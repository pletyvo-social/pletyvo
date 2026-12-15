import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `groups.members_write_as_group`: whether members who aren't moderators
 * may write as the group too. Off unless the group's admins turn it on.
 */
export class MembersWriteAsGroup1797600000000 implements MigrationInterface {
  name = 'MembersWriteAsGroup1797600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "groups"
        ADD COLUMN "members_write_as_group" boolean NOT NULL DEFAULT false
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "groups" DROP COLUMN "members_write_as_group"
    `);
  }
}
