import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `group_members.group_actor_id` points at any group's actor, and
 * `remote_groups`: a small card of each group on another Pletyvo server
 * that people here are in (asked to join, invited, members), for their
 * lists, refreshed from what its server answers. Its name and description
 * stay on its actor; its pictures are copies here. Not a copy of the group:
 * its server decides everything (docs/guide/federation.md).
 */
export class RemoteGroups1798600000000 implements MigrationInterface {
  name = 'RemoteGroups1798600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // People here keep their copy of a membership in a group elsewhere in
    // group_members too: its group is any group's actor, not only a group here.
    await queryRunner.query(`
      ALTER TABLE "group_members"
        DROP CONSTRAINT "group_members_group_actor_id_fkey",
        ADD CONSTRAINT "group_members_group_actor_id_fkey"
          FOREIGN KEY ("group_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
    `);
    await queryRunner.query(`
      CREATE TABLE "remote_groups" (
        "actor_id" uuid NOT NULL,
        "rules" text,
        "topics" text array NOT NULL DEFAULT '{}',
        "join_policy" text NOT NULL,
        "post_policy" text NOT NULL,
        "accent" text NOT NULL,
        "cover_pattern" text NOT NULL,
        "avatar_media_id" uuid,
        "cover_media_id" uuid,
        "members" integer NOT NULL DEFAULT 0,
        "refreshed_at" timestamptz NOT NULL,
        CONSTRAINT "remote_groups_pkey" PRIMARY KEY ("actor_id"),
        CONSTRAINT "remote_groups_join_policy_check"
          CHECK ("join_policy" IN ('open', 'request', 'invite')),
        CONSTRAINT "remote_groups_post_policy_check"
          CHECK ("post_policy" IN ('members', 'admins')),
        CONSTRAINT "remote_groups_members_check" CHECK ("members" >= 0),
        CONSTRAINT "remote_groups_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "remote_groups_avatar_media_id_fkey"
          FOREIGN KEY ("avatar_media_id") REFERENCES "media" ("id") ON DELETE SET NULL,
        CONSTRAINT "remote_groups_cover_media_id_fkey"
          FOREIGN KEY ("cover_media_id") REFERENCES "media" ("id") ON DELETE SET NULL
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "remote_groups"`);
    // The copies of memberships in groups elsewhere go: they can't point at a group here.
    await queryRunner.query(`
      DELETE FROM "group_members" m
        WHERE NOT EXISTS (SELECT 1 FROM "groups" g WHERE g."actor_id" = m."group_actor_id")
    `);
    await queryRunner.query(`
      ALTER TABLE "group_members"
        DROP CONSTRAINT "group_members_group_actor_id_fkey",
        ADD CONSTRAINT "group_members_group_actor_id_fkey"
          FOREIGN KEY ("group_actor_id") REFERENCES "groups" ("actor_id") ON DELETE CASCADE
    `);
  }
}
