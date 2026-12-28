import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes for the two slow reads of posts:
 *
 * - Walls, their counts and the feed read posts proper. Comments sit on the
 *   same wall and outnumber them, so with `posts_wall_actor_id_id_idx` a
 *   busy group's page read thousands of comments to show 20 posts. The index
 *   that takes its place leaves them out: a comment is read by its post.
 * - Search (`content_source ILIKE '%text%'`) had none: words few posts
 *   have, or none, read every post. Trigrams serve three characters or more.
 *
 * `pg_trgm` comes with Postgres, and the database's owner may create it.
 */
export class PostWallAndSearchIndexes1800700000000 implements MigrationInterface {
  name = 'PostWallAndSearchIndexes1800700000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE EXTENSION IF NOT EXISTS "pg_trgm"`);
    await q.query(`
      CREATE INDEX "posts_content_source_trgm_idx" ON "posts" USING gin ("content_source" gin_trgm_ops)
        WHERE "deleted_at" IS NULL AND "reply_to_post_id" IS NULL
    `);
    await q.query(`
      CREATE INDEX "posts_wall_actor_id_id_top_level_idx" ON "posts" ("wall_actor_id", "id" DESC)
        WHERE "deleted_at" IS NULL AND "reply_to_post_id" IS NULL
    `);
    // Last: it locks out readers too, until the migration ends.
    await q.query(`DROP INDEX "posts_wall_actor_id_id_idx"`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE INDEX "posts_wall_actor_id_id_idx" ON "posts" ("wall_actor_id", "id" DESC)
        WHERE "deleted_at" IS NULL
    `);
    await q.query(`DROP INDEX "posts_wall_actor_id_id_top_level_idx"`);
    // The extension stays: it may have been there before, for something else.
    await q.query(`DROP INDEX "posts_content_source_trgm_idx"`);
  }
}
