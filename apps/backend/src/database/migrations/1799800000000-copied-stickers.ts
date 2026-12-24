import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A sticker from a pack on another server, sent in a group here: a copy of
 * its picture (`posts.sticker_media_id`), of no pack here.
 */
export class CopiedStickers1799800000000 implements MigrationInterface {
  name = 'CopiedStickers1799800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "posts"
        ADD COLUMN "sticker_media_id" uuid,
        ADD CONSTRAINT "posts_sticker_media_id_fkey"
          FOREIGN KEY ("sticker_media_id") REFERENCES "media" ("id") ON DELETE SET NULL
    `);
    await queryRunner.query(`
      CREATE INDEX "posts_sticker_media_id_idx" ON "posts" ("sticker_media_id")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "posts" DROP COLUMN "sticker_media_id"
    `);
  }
}
