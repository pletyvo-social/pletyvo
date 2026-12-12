import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Comments: posts with reply_to_post_id set. A post's comments, newest first,
 * from a cursor get their own index; and when a post's row is removed (its
 * author's or wall's actor is), its comments go with it rather than turning
 * into posts on the wall.
 */
export class Comments1796920000000 implements MigrationInterface {
  name = 'Comments1796920000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // WHERE reply_to_post_id = ? AND id < ? ORDER BY id DESC.
    await queryRunner.query(`
      CREATE INDEX "posts_reply_to_post_id_id_idx" ON "posts" ("reply_to_post_id", "id" DESC)
        WHERE "deleted_at" IS NULL AND "reply_to_post_id" IS NOT NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "posts"
        DROP CONSTRAINT "posts_reply_to_post_id_fkey",
        ADD CONSTRAINT "posts_reply_to_post_id_fkey"
          FOREIGN KEY ("reply_to_post_id") REFERENCES "posts" ("id") ON DELETE CASCADE
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "posts"
        DROP CONSTRAINT "posts_reply_to_post_id_fkey",
        ADD CONSTRAINT "posts_reply_to_post_id_fkey"
          FOREIGN KEY ("reply_to_post_id") REFERENCES "posts" ("id") ON DELETE SET NULL
    `);
    await queryRunner.query(`DROP INDEX "posts_reply_to_post_id_id_idx"`);
  }
}
