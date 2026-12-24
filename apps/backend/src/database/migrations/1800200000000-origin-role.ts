import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * For a copy of a membership in a group of another server: the role it has
 * there (`group_members.origin_role`), to show it. Apart from `role`, which
 * stays `member`: no rule of this server may go by what another one says.
 */
export class OriginRole1800200000000 implements MigrationInterface {
  name = 'OriginRole1800200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "group_members"
        ADD COLUMN "origin_role" text,
        ADD CONSTRAINT "group_members_origin_role_check"
          CHECK ("origin_role" IN ('member', 'moderator', 'admin', 'owner'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "group_members" DROP COLUMN "origin_role"
    `);
  }
}
