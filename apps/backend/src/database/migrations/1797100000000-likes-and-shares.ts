import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Likes and shares (src/posts). post_likes: who likes a post or a comment,
 * here or on another server. posts.shared_post_id: a post that shares
 * another; a comment shares nothing. undone_likes: Likes other servers took
 * back, for a day, so a Like processed after its Undo is dropped
 * (src/federation).
 *
 * Code before this migration reads every row in posts as a post of its own,
 * and a share without words would show there as an empty one. So `down`
 * moves the live shares out of posts, with the comments under them, into
 * posts_shares_reverted, where older code can't show or federate them; `up`
 * puts back those whose actors are still there, each comment only under its
 * share. Notifications about them go with the rows, and likes with their
 * table; neither comes back. The `like` notifications go too, as the likes
 * they tell of no longer exist; the repost ones stay, as shares come back. A deleted share stays in posts: older code
 * reads it as the deleted post it is. While they wait, a trigger deletes
 * what an actor that is removed wrote or has on their wall, so nothing
 * deleted keeps its text. A shared post that older code deletes leaves its
 * shares, as here; one whose row is gone by `up` leaves them sharing
 * nothing (ON DELETE SET NULL). The table has no foreign keys: reverting
 * older migrations still drops posts and actors, and keeps it.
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
      CREATE TABLE "undone_likes" (
        "uri" text NOT NULL,
        "actor_uri" text NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "undone_likes_pkey" PRIMARY KEY ("uri", "actor_uri")
      )
    `);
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
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "posts_shares_reverted" ON "actors"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS "posts_shares_reverted_of_actor"()`,
    );
    const [{ reverted }] = (await queryRunner.query(
      `SELECT to_regclass('posts_shares_reverted') IS NOT NULL AS "reverted"`,
    )) as { reverted: boolean }[];
    if (!reverted) return;
    // posts_shares_reverted has the columns of posts as `down` found them,
    // shared_post_id included, in the same order.
    await queryRunner.query(`
      UPDATE "posts_shares_reverted" "s" SET "shared_post_id" = NULL
        WHERE NOT EXISTS (SELECT 1 FROM "posts" "o" WHERE "o"."id" = "s"."shared_post_id")
          AND NOT EXISTS (
            SELECT 1 FROM "posts_shares_reverted" "o" WHERE "o"."id" = "s"."shared_post_id"
          )
    `);
    const actorsExist = `
      EXISTS (SELECT 1 FROM "actors" "a" WHERE "a"."id" = "s"."author_actor_id")
      AND EXISTS (SELECT 1 FROM "actors" "a" WHERE "a"."id" = "s"."wall_actor_id")`;
    await queryRunner.query(`
      INSERT INTO "posts" SELECT "s".* FROM "posts_shares_reverted" "s"
        WHERE "s"."reply_to_post_id" IS NULL AND ${actorsExist}
    `);
    await queryRunner.query(`
      INSERT INTO "posts" SELECT "s".* FROM "posts_shares_reverted" "s"
        WHERE EXISTS (
          SELECT 1 FROM "posts" "p"
          WHERE "p"."id" = "s"."reply_to_post_id" AND "p"."deleted_at" IS NULL
        )
        AND ${actorsExist}
    `);
    await queryRunner.query(`DROP TABLE "posts_shares_reverted"`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "notifications" WHERE "type" = 'like'`,
    );
    const [{ shares }] = (await queryRunner.query(
      `SELECT EXISTS (
        SELECT 1 FROM "posts" WHERE "shared_post_id" IS NOT NULL AND "deleted_at" IS NULL
      ) AS "shares"`,
    )) as { shares: boolean }[];
    if (shares) {
      await queryRunner.query(`
        CREATE TABLE "posts_shares_reverted" (LIKE "posts" INCLUDING DEFAULTS)
      `);
      // Live shares, and the live comments under them.
      await queryRunner.query(`
        INSERT INTO "posts_shares_reverted"
          SELECT * FROM "posts"
          WHERE "shared_post_id" IS NOT NULL AND "deleted_at" IS NULL
      `);
      await queryRunner.query(`
        INSERT INTO "posts_shares_reverted"
          SELECT "c".* FROM "posts" "c"
          JOIN "posts_shares_reverted" "s" ON "s"."id" = "c"."reply_to_post_id"
          WHERE "c"."deleted_at" IS NULL
      `);
      // Their comments go with them (ON DELETE CASCADE).
      await queryRunner.query(`
        DELETE FROM "posts" WHERE "shared_post_id" IS NOT NULL AND "deleted_at" IS NULL
      `);
      await queryRunner.query(`
        CREATE FUNCTION "posts_shares_reverted_of_actor"() RETURNS trigger
          LANGUAGE plpgsql AS $$
          BEGIN
            DELETE FROM "posts_shares_reverted"
              WHERE "author_actor_id" = OLD."id" OR "wall_actor_id" = OLD."id";
            RETURN NULL;
          END
          $$
      `);
      await queryRunner.query(`
        CREATE TRIGGER "posts_shares_reverted"
          AFTER DELETE ON "actors"
          FOR EACH ROW EXECUTE FUNCTION "posts_shares_reverted_of_actor"()
      `);
    }
    await queryRunner.query(`DROP INDEX "posts_shared_post_id_idx"`);
    await queryRunner.query(`
      ALTER TABLE "posts"
        DROP CONSTRAINT "posts_reply_or_share_check",
        DROP CONSTRAINT "posts_shared_post_id_fkey",
        DROP COLUMN "shared_post_id"
    `);
    await queryRunner.query(`DROP TABLE "undone_likes"`);
    await queryRunner.query(`DROP TABLE "post_likes"`);
  }
}
