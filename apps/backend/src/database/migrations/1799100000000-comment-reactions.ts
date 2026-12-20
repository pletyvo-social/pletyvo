import type { MigrationInterface, QueryRunner } from 'typeorm';

const NOTIFICATIONS = `'friend_request', 'friend_accepted', 'comment', 'reply', 'like', 'repost', 'mention', 'wall_post', 'group_invite', 'group_join_request', 'group_join_approved'`;

/**
 * Emoji reactions to comments, one per person and comment, and the
 * `reaction` notification that tells a comment's author (which a person
 * can turn off, as every type).
 */
export class CommentReactions1799100000000 implements MigrationInterface {
  name = 'CommentReactions1799100000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
CREATE TABLE post_reactions (
  post_id uuid NOT NULL CONSTRAINT post_reactions_post_id_fkey REFERENCES posts(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL CONSTRAINT post_reactions_actor_id_fkey REFERENCES actors(id) ON DELETE CASCADE,
  emoji text NOT NULL,
  uri text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT post_reactions_pkey PRIMARY KEY (post_id, actor_id),
  CONSTRAINT post_reactions_uri_key UNIQUE (uri),
  CONSTRAINT post_reactions_emoji_check CHECK (octet_length(emoji) BETWEEN 1 AND 64)
);
CREATE INDEX post_reactions_actor_id_idx ON post_reactions(actor_id);
CREATE INDEX post_reactions_post_id_emoji_idx ON post_reactions(post_id, emoji);
`);
    await q.query(`
      ALTER TABLE "notifications"
        DROP CONSTRAINT "notifications_type_check",
        ADD CONSTRAINT "notifications_type_check"
          CHECK ("type" IN (${NOTIFICATIONS}, 'reaction'))
    `);
    await q.query(`
      ALTER TABLE "notification_settings"
        DROP CONSTRAINT "notification_settings_muted_types_check",
        ADD CONSTRAINT "notification_settings_muted_types_check"
          CHECK ("muted_types" <@ ARRAY[${NOTIFICATIONS}, 'message', 'reaction']::text[])
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // The narrower rules have no `reaction`: its notifications and mutes go.
    await q.query(`DELETE FROM "notifications" WHERE "type" = 'reaction'`);
    await q.query(`
      UPDATE "notification_settings"
      SET "muted_types" = array_remove("muted_types", 'reaction')
      WHERE 'reaction' = ANY ("muted_types")
    `);
    await q.query(`
      ALTER TABLE "notification_settings"
        DROP CONSTRAINT "notification_settings_muted_types_check",
        ADD CONSTRAINT "notification_settings_muted_types_check"
          CHECK ("muted_types" <@ ARRAY[${NOTIFICATIONS}, 'message']::text[])
    `);
    await q.query(`
      ALTER TABLE "notifications"
        DROP CONSTRAINT "notifications_type_check",
        ADD CONSTRAINT "notifications_type_check"
          CHECK ("type" IN (${NOTIFICATIONS}))
    `);
    await q.query(`DROP TABLE post_reactions`);
  }
}
