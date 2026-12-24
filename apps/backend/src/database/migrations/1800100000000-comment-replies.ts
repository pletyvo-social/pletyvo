import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Which comment, under the same post, a comment answers. */
export class CommentReplies1800100000000 implements MigrationInterface {
  name = 'CommentReplies1800100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "posts"
        ADD COLUMN "reply_to_comment_id" uuid,
        ADD CONSTRAINT "posts_reply_to_comment_id_fkey"
          FOREIGN KEY ("reply_to_comment_id") REFERENCES "posts" ("id") ON DELETE SET NULL
    `);
    await queryRunner.query(`
      CREATE INDEX "posts_reply_to_comment_id_idx" ON "posts" ("reply_to_comment_id")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "posts" DROP COLUMN "reply_to_comment_id"
    `);
  }
}
