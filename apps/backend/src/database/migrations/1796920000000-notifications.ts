import type { MigrationInterface, QueryRunner } from 'typeorm';

const TYPES = `'friend_request', 'friend_accepted', 'comment', 'reply', 'like', 'repost', 'mention', 'wall_post', 'group_invite', 'group_join_request', 'group_join_approved'`;

/**
 * notifications (src/notifications): one row per thing told to one person
 * of this server, and each person's settings and "read up to" marker.
 */
export class Notifications1796920000000 implements MigrationInterface {
  name = 'Notifications1796920000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "notifications" (
        "id" uuid NOT NULL,
        "recipient_user_id" uuid NOT NULL,
        "type" text NOT NULL,
        "actor_id" uuid NOT NULL,
        "post_id" uuid,
        "comment_id" uuid,
        "group_id" uuid,
        "group_key" text NOT NULL,
        "source_key" text NOT NULL,
        "activity_uri" text,
        "read_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "notifications_recipient_user_id_source_key_key"
          UNIQUE ("recipient_user_id", "source_key"),
        CONSTRAINT "notifications_type_check" CHECK ("type" IN (${TYPES})),
        CONSTRAINT "notifications_recipient_user_id_fkey"
          FOREIGN KEY ("recipient_user_id") REFERENCES "users" ("id") ON DELETE CASCADE,
        CONSTRAINT "notifications_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "notifications_post_id_fkey"
          FOREIGN KEY ("post_id") REFERENCES "posts" ("id") ON DELETE CASCADE,
        CONSTRAINT "notifications_group_id_fkey"
          FOREIGN KEY ("group_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    // A person's list, the latest first (an index scanned backwards).
    await queryRunner.query(`
      CREATE INDEX "notifications_recipient_user_id_id_idx"
        ON "notifications" ("recipient_user_id", "id")
    `);
    await queryRunner.query(`
      CREATE INDEX "notifications_recipient_user_id_group_key_id_idx"
        ON "notifications" ("recipient_user_id", "group_key", "id")
    `);
    // What unnotify() deletes: by source for every recipient, and by post.
    await queryRunner.query(`
      CREATE INDEX "notifications_source_key_idx" ON "notifications" ("source_key")
    `);
    await queryRunner.query(`
      CREATE INDEX "notifications_post_id_idx" ON "notifications" ("post_id")
    `);
    await queryRunner.query(`
      CREATE TABLE "notification_settings" (
        "user_id" uuid NOT NULL,
        "muted_types" text[] NOT NULL DEFAULT '{}',
        "read_upto" uuid,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "notification_settings_pkey" PRIMARY KEY ("user_id"),
        CONSTRAINT "notification_settings_muted_types_check"
          CHECK ("muted_types" <@ ARRAY[${TYPES}]::text[]),
        CONSTRAINT "notification_settings_user_id_fkey"
          FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "notification_settings"`);
    await queryRunner.query(`DROP TABLE "notifications"`);
  }
}
