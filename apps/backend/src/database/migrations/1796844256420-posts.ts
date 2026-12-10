import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * posts and post_media (src/posts). Also lets a wall be closed to everyone:
 * profile_settings.wall_policy takes 'nobody_else'.
 */
export class Posts1796844256420 implements MigrationInterface {
  name = 'Posts1796844256420';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "posts" (
        "id" uuid NOT NULL,
        "uri" text NOT NULL,
        "author_actor_id" uuid NOT NULL,
        "wall_actor_id" uuid NOT NULL,
        "content_source" text,
        "content_html" text NOT NULL,
        "visibility" text NOT NULL DEFAULT 'public',
        "reply_to_post_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "edited_at" timestamptz,
        "deleted_at" timestamptz,
        CONSTRAINT "posts_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "posts_uri_key" UNIQUE ("uri"),
        CONSTRAINT "posts_visibility_check"
          CHECK ("visibility" IN ('public', 'followers', 'wall_only')),
        CONSTRAINT "posts_author_actor_id_fkey"
          FOREIGN KEY ("author_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "posts_wall_actor_id_fkey"
          FOREIGN KEY ("wall_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "posts_reply_to_post_id_fkey"
          FOREIGN KEY ("reply_to_post_id") REFERENCES "posts" ("id") ON DELETE SET NULL
      )
    `);
    // A wall, newest first, from a cursor: WHERE wall_actor_id = ? AND id < ? ORDER BY id DESC.
    await queryRunner.query(`
      CREATE INDEX "posts_wall_actor_id_id_idx" ON "posts" ("wall_actor_id", "id" DESC)
        WHERE "deleted_at" IS NULL
    `);
    await queryRunner.query(
      `CREATE INDEX "posts_author_actor_id_idx" ON "posts" ("author_actor_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "post_media" (
        "post_id" uuid NOT NULL,
        "position" smallint NOT NULL,
        "media_id" uuid NOT NULL,
        CONSTRAINT "post_media_pkey" PRIMARY KEY ("post_id", "position"),
        CONSTRAINT "post_media_post_id_media_id_key" UNIQUE ("post_id", "media_id"),
        CONSTRAINT "post_media_position_check" CHECK ("position" BETWEEN 0 AND 9),
        CONSTRAINT "post_media_post_id_fkey"
          FOREIGN KEY ("post_id") REFERENCES "posts" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      ALTER TABLE "profile_settings"
        DROP CONSTRAINT "profile_settings_wall_policy_check",
        ADD CONSTRAINT "profile_settings_wall_policy_check"
          CHECK ("wall_policy" IN ('owner_only', 'signed_in', 'nobody_else'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The narrowest open setting that existed before: a closed wall becomes the owner's.
    await queryRunner.query(`
      UPDATE "profile_settings" SET "wall_policy" = 'owner_only' WHERE "wall_policy" = 'nobody_else'
    `);
    await queryRunner.query(`
      ALTER TABLE "profile_settings"
        DROP CONSTRAINT "profile_settings_wall_policy_check",
        ADD CONSTRAINT "profile_settings_wall_policy_check"
          CHECK ("wall_policy" IN ('owner_only', 'signed_in'))
    `);
    await queryRunner.query(`DROP TABLE "post_media"`);
    await queryRunner.query(`DROP TABLE "posts"`);
  }
}
