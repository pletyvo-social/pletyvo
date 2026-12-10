import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * groups and group_members (src/groups). A group is an actor of type
 * 'group'; its slug, name and description stay on actors, its look in
 * profile_appearance.
 */
export class Groups1796893926000 implements MigrationInterface {
  name = 'Groups1796893926000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "groups" (
        "actor_id" uuid NOT NULL,
        "topics" text array NOT NULL DEFAULT '{}',
        "join_policy" text NOT NULL DEFAULT 'open',
        "post_policy" text NOT NULL DEFAULT 'members',
        "created_by_actor_id" uuid,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "groups_pkey" PRIMARY KEY ("actor_id"),
        CONSTRAINT "groups_join_policy_check"
          CHECK ("join_policy" IN ('open', 'request', 'invite')),
        CONSTRAINT "groups_post_policy_check" CHECK ("post_policy" IN ('members', 'admins')),
        CONSTRAINT "groups_topics_check" CHECK (cardinality("topics") <= 5),
        CONSTRAINT "groups_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "groups_created_by_actor_id_fkey"
          FOREIGN KEY ("created_by_actor_id") REFERENCES "actors" ("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "groups_topics_idx" ON "groups" USING gin ("topics")`,
    );
    await queryRunner.query(`
      CREATE TABLE "group_members" (
        "id" uuid NOT NULL,
        "group_actor_id" uuid NOT NULL,
        "member_actor_id" uuid NOT NULL,
        "role" text NOT NULL DEFAULT 'member',
        "status" text NOT NULL,
        "joined_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "group_members_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "group_members_group_actor_id_member_actor_id_key"
          UNIQUE ("group_actor_id", "member_actor_id"),
        CONSTRAINT "group_members_role_check"
          CHECK ("role" IN ('member', 'moderator', 'admin', 'owner')),
        CONSTRAINT "group_members_status_check"
          CHECK ("status" IN ('active', 'pending', 'invited', 'banned')),
        CONSTRAINT "group_members_active_check" CHECK ("status" = 'active' OR "role" = 'member'),
        CONSTRAINT "group_members_joined_at_check"
          CHECK ("status" <> 'active' OR "joined_at" IS NOT NULL),
        CONSTRAINT "group_members_group_actor_id_fkey"
          FOREIGN KEY ("group_actor_id") REFERENCES "groups" ("actor_id") ON DELETE CASCADE,
        CONSTRAINT "group_members_member_actor_id_fkey"
          FOREIGN KEY ("member_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "group_members_group_actor_id_status_id_idx"
        ON "group_members" ("group_actor_id", "status", "id")
    `);
    await queryRunner.query(`
      CREATE INDEX "group_members_member_actor_id_status_idx"
        ON "group_members" ("member_actor_id", "status")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The groups' actors stay, with their posts: deleting them would take
    // every post on their walls along.
    await queryRunner.query(`DROP TABLE "group_members"`);
    await queryRunner.query(`DROP TABLE "groups"`);
  }
}
