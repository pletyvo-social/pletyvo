import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The drafts of pending posts already published (`published_drafts`), so
 * one sent again isn't posted twice; when a pending post was sent to
 * another server (`sent_at`); and sizes of media past 2 GiB.
 */
export class PublishedDrafts1800500000000 implements MigrationInterface {
  name = 'PublishedDrafts1800500000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "media" ALTER COLUMN "size" TYPE bigint`);
    await q.query(
      `ALTER TABLE "pending_posts" ADD COLUMN "sent_at" timestamptz`,
    );
    await q.query(`
      CREATE TABLE "published_drafts" (
        "user_id" uuid NOT NULL,
        "draft_id" uuid NOT NULL,
        "pending_id" uuid NOT NULL,
        "wall" text NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "published_drafts_pkey" PRIMARY KEY ("user_id", "draft_id"),
        CONSTRAINT "published_drafts_user_id_fkey" FOREIGN KEY ("user_id")
          REFERENCES "users" ("id") ON DELETE CASCADE
      )
    `);
    await q.query(
      `CREATE INDEX "published_drafts_created_at_idx" ON "published_drafts" ("created_at")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "published_drafts"`);
    await q.query(`ALTER TABLE "pending_posts" DROP COLUMN "sent_at"`);
    // A size the narrower type can't hold becomes the largest it can.
    await q.query(`
      ALTER TABLE "media" ALTER COLUMN "size" TYPE integer
        USING LEAST("size", 2147483647)::integer
    `);
  }
}
