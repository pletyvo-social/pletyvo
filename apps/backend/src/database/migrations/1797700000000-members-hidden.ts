import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `groups.members_hidden`: whether only the group's moderators and up see
 * who is in it. Off unless the group's admins turn it on.
 */
export class MembersHidden1797700000000 implements MigrationInterface {
  name = 'MembersHidden1797700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "groups"
        ADD COLUMN "members_hidden" boolean NOT NULL DEFAULT false
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "groups" DROP COLUMN "members_hidden"
    `);
  }
}
