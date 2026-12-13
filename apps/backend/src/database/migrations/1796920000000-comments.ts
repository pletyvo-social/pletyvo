import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Comments: posts with reply_to_post_id set. A post's comments, newest first,
 * from a cursor get their own index; and when a post's row is removed (its
 * author's or wall's actor is), its comments go with it rather than turning
 * into posts on the wall.
 *
 * Code before this migration reads every row in posts as a post. So `down`
 * moves any comments out of posts, into posts_comments_reverted, where older
 * code can't show or federate them; `up` puts back those whose post and
 * actors are still there. While they wait, triggers delete the comments of a
 * post that older code deletes, or of a post or actor that is removed, so
 * nothing deleted keeps its text. The table has no foreign keys: reverting
 * older migrations still drops posts and actors, and keeps it.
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
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "posts_comments_reverted" ON "posts"`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "posts_comments_reverted" ON "actors"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS "posts_comments_reverted_of_post"()`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS "posts_comments_reverted_of_actor"()`,
    );
    const [{ reverted }] = (await queryRunner.query(
      `SELECT to_regclass('posts_comments_reverted') IS NOT NULL AS "reverted"`,
    )) as { reverted: boolean }[];
    if (reverted) {
      await queryRunner.query(`
        INSERT INTO "posts" SELECT "c".* FROM "posts_comments_reverted" "c"
          WHERE EXISTS (
            SELECT 1 FROM "posts" "p"
            WHERE "p"."id" = "c"."reply_to_post_id" AND "p"."deleted_at" IS NULL
          )
          AND EXISTS (SELECT 1 FROM "actors" "a" WHERE "a"."id" = "c"."author_actor_id")
          AND EXISTS (SELECT 1 FROM "actors" "a" WHERE "a"."id" = "c"."wall_actor_id")
      `);
      await queryRunner.query(`DROP TABLE "posts_comments_reverted"`);
    }
    // A deleted post's comments are deleted with it.
    await queryRunner.query(`
      UPDATE "posts" "c"
        SET "content_source" = '', "content_html" = '', "deleted_at" = now()
        FROM "posts" "p"
        WHERE "c"."reply_to_post_id" = "p"."id"
          AND "p"."deleted_at" IS NOT NULL AND "c"."deleted_at" IS NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const [{ comments }] = (await queryRunner.query(
      `SELECT EXISTS (SELECT 1 FROM "posts" WHERE "reply_to_post_id" IS NOT NULL) AS "comments"`,
    )) as { comments: boolean }[];
    if (comments) {
      await queryRunner.query(`
        CREATE TABLE "posts_comments_reverted" (LIKE "posts" INCLUDING DEFAULTS)
      `);
      // Deleted comments aren't kept, nor those of deleted posts.
      await queryRunner.query(`
        INSERT INTO "posts_comments_reverted"
          SELECT "c".* FROM "posts" "c" JOIN "posts" "p" ON "p"."id" = "c"."reply_to_post_id"
          WHERE "c"."deleted_at" IS NULL AND "p"."deleted_at" IS NULL
      `);
      await queryRunner.query(
        `DELETE FROM "posts" WHERE "reply_to_post_id" IS NOT NULL`,
      );
      // Older code deletes a post by emptying its row; either way, its
      // comments go.
      await queryRunner.query(`
        CREATE FUNCTION "posts_comments_reverted_of_post"() RETURNS trigger
          LANGUAGE plpgsql AS $$
          BEGIN
            IF TG_OP = 'UPDATE' AND NEW."deleted_at" IS NULL THEN
              RETURN NULL;
            END IF;
            DELETE FROM "posts_comments_reverted" WHERE "reply_to_post_id" = OLD."id";
            RETURN NULL;
          END
          $$
      `);
      await queryRunner.query(`
        CREATE TRIGGER "posts_comments_reverted"
          AFTER UPDATE OF "deleted_at" OR DELETE ON "posts"
          FOR EACH ROW EXECUTE FUNCTION "posts_comments_reverted_of_post"()
      `);
      await queryRunner.query(`
        CREATE FUNCTION "posts_comments_reverted_of_actor"() RETURNS trigger
          LANGUAGE plpgsql AS $$
          BEGIN
            DELETE FROM "posts_comments_reverted"
              WHERE "author_actor_id" = OLD."id" OR "wall_actor_id" = OLD."id";
            RETURN NULL;
          END
          $$
      `);
      await queryRunner.query(`
        CREATE TRIGGER "posts_comments_reverted"
          AFTER DELETE ON "actors"
          FOR EACH ROW EXECUTE FUNCTION "posts_comments_reverted_of_actor"()
      `);
    }
    await queryRunner.query(`
      ALTER TABLE "posts"
        DROP CONSTRAINT "posts_reply_to_post_id_fkey",
        ADD CONSTRAINT "posts_reply_to_post_id_fkey"
          FOREIGN KEY ("reply_to_post_id") REFERENCES "posts" ("id") ON DELETE SET NULL
    `);
    await queryRunner.query(`DROP INDEX "posts_reply_to_post_id_id_idx"`);
  }
}
