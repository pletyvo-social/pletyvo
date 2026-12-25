import type { MigrationInterface, QueryRunner } from 'typeorm';

const NOTIFICATIONS = `'friend_request', 'friend_accepted', 'comment', 'reply', 'like', 'repost', 'mention', 'wall_post', 'group_invite', 'group_join_request', 'group_join_approved', 'reaction'`;

/**
 * Videos in posts (`media` of kind `post_video`), posts waiting for their
 * photos and videos to be processed (`pending_posts`), and the
 * `post_failed` notification that tells an author theirs couldn't be
 * published, with what it said.
 */
export class PendingPosts1800400000000 implements MigrationInterface {
  name = 'PendingPosts1800400000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "media"
        ADD COLUMN "duration_ms" integer,
        DROP CONSTRAINT "media_kind_check",
        ADD CONSTRAINT "media_kind_check"
          CHECK ("kind" IN ('avatar', 'cover', 'post_image', 'sticker', 'post_video')),
        ADD CONSTRAINT "media_duration_check"
          CHECK (("kind" = 'post_video') = ("duration_ms" IS NOT NULL))
    `);
    await q.query(`
      CREATE TABLE "pending_posts" (
        "id" uuid NOT NULL DEFAULT uuidv7(),
        "user_id" uuid NOT NULL,
        "draft_id" uuid NOT NULL,
        "wall" text NOT NULL,
        "input" jsonb NOT NULL,
        "files" jsonb NOT NULL,
        "attempts" smallint NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pending_posts_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "pending_posts_user_id_draft_id_key" UNIQUE ("user_id", "draft_id"),
        CONSTRAINT "pending_posts_user_id_fkey" FOREIGN KEY ("user_id")
          REFERENCES "users" ("id") ON DELETE CASCADE
      )
    `);
    await q.query(
      `CREATE INDEX "pending_posts_created_at_idx" ON "pending_posts" ("created_at")`,
    );
    await q.query(`
      ALTER TABLE "notifications"
        ADD COLUMN "failed_post_text" text,
        ADD COLUMN "failure" text,
        DROP CONSTRAINT "notifications_type_check",
        ADD CONSTRAINT "notifications_type_check"
          CHECK ("type" IN (${NOTIFICATIONS}, 'post_failed'))
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // The narrower rules have no videos and no failed posts: they go.
    await q.query(`DELETE FROM "notifications" WHERE "type" = 'post_failed'`);
    await q.query(`
      ALTER TABLE "notifications"
        DROP COLUMN "failed_post_text",
        DROP COLUMN "failure",
        DROP CONSTRAINT "notifications_type_check",
        ADD CONSTRAINT "notifications_type_check"
          CHECK ("type" IN (${NOTIFICATIONS}))
    `);
    await q.query(`DROP TABLE "pending_posts"`);
    await q.query(`DELETE FROM "media" WHERE "kind" = 'post_video'`);
    await q.query(`
      ALTER TABLE "media"
        DROP CONSTRAINT "media_duration_check",
        DROP COLUMN "duration_ms",
        DROP CONSTRAINT "media_kind_check",
        ADD CONSTRAINT "media_kind_check"
          CHECK ("kind" IN ('avatar', 'cover', 'post_image', 'sticker'))
    `);
  }
}
