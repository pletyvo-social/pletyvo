import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Where the copies of a remote group's avatar and cover came from
 * (`remote_groups.avatar_source`, `cover_source`): a picture is copied from
 * its server once, and again only when the group shows another.
 */
export class RemoteGroupPictures1798700000000 implements MigrationInterface {
  name = 'RemoteGroupPictures1798700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "remote_groups"
        ADD COLUMN "avatar_source" text,
        ADD COLUMN "cover_source" text
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "remote_groups"
        DROP COLUMN "avatar_source",
        DROP COLUMN "cover_source"
    `);
  }
}
