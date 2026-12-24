import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Which membership of a group another server's news is about, so that late
 * news can't end or bring back one: `group_members.revision`, up by one
 * with each change of status or role; for a copy of a membership in a group
 * of another server, its id there (`origin_id`); and the newest id that
 * ended there, per group and person (`ended_group_memberships`).
 */
export class MembershipIds1799700000000 implements MigrationInterface {
  name = 'MembershipIds1799700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "group_members"
        ADD COLUMN "origin_id" uuid,
        ADD COLUMN "revision" integer NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      CREATE TABLE "ended_group_memberships" (
        "group_actor_id" uuid NOT NULL,
        "member_actor_id" uuid NOT NULL,
        "origin_id" uuid NOT NULL,
        CONSTRAINT "ended_group_memberships_pkey"
          PRIMARY KEY ("group_actor_id", "member_actor_id"),
        CONSTRAINT "ended_group_memberships_group_actor_id_fkey"
          FOREIGN KEY ("group_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "ended_group_memberships_member_actor_id_fkey"
          FOREIGN KEY ("member_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "ended_group_memberships_member_actor_id_idx"
        ON "ended_group_memberships" ("member_actor_id")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "ended_group_memberships"`);
    await queryRunner.query(`
      ALTER TABLE "group_members"
        DROP COLUMN "revision",
        DROP COLUMN "origin_id"
    `);
  }
}
