import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Likes and shares (src/posts). post_likes: who likes a post or a comment,
 * here or on another server. posts.shared_post_id: a post that shares
 * another; a comment shares nothing.
 */
export class LikesAndShares1797100000000 implements MigrationInterface {
  name = 'LikesAndShares1797100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "post_likes" (
        "post_id" uuid NOT NULL,
        "actor_id" uuid NOT NULL,
        "uri" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "post_likes_pkey" PRIMARY KEY ("post_id", "actor_id"),
        CONSTRAINT "post_likes_uri_key" UNIQUE ("uri"),
        CONSTRAINT "post_likes_post_id_fkey"
          FOREIGN KEY ("post_id") REFERENCES "posts" ("id") ON DELETE CASCADE,
        CONSTRAINT "post_likes_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "post_likes_actor_id_idx" ON "post_likes" ("actor_id")`,
    );
    await queryRunner.query(`
      ALTER TABLE "posts"
        ADD "shared_post_id" uuid,
        ADD CONSTRAINT "posts_shared_post_id_fkey"
          FOREIGN KEY ("shared_post_id") REFERENCES "posts" ("id") ON DELETE SET NULL,
        ADD CONSTRAINT "posts_reply_or_share_check"
          CHECK ("reply_to_post_id" IS NULL OR "shared_post_id" IS NULL)
    `);
    // The shares of a post, for SET NULL when it goes.
    await queryRunner.query(`
      CREATE INDEX "posts_shared_post_id_idx" ON "posts" ("shared_post_id")
        WHERE "shared_post_id" IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "posts_shared_post_id_idx"`);
    await queryRunner.query(`
      ALTER TABLE "posts"
        DROP CONSTRAINT "posts_reply_or_share_check",
        DROP CONSTRAINT "posts_shared_post_id_fkey",
        DROP COLUMN "shared_post_id"
    `);
    await queryRunner.query(`DROP TABLE "post_likes"`);
  }
}
