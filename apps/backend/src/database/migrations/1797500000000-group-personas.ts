import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Personas in groups, posts made as one or as the group, and a pinned post
 * per group (src/personas):
 *
 * - `persona`, a third actor type: a profile someone made for one group,
 *   with its own address (`/personas/{name}`) and keys;
 * - `personas`, whose each one is and the group it writes in;
 * - `posts.posted_by_actor_id`, the person who wrote a post or comment
 *   whose author is a persona of theirs or the group;
 * - `groups.personas_allowed`, whether members may make new ones there;
 * - `groups.pinned_post_id`, the post at the top of the group's wall.
 */
export class GroupPersonas1797500000000 implements MigrationInterface {
  name = 'GroupPersonas1797500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "actors"
        DROP CONSTRAINT "actors_type_check",
        ADD CONSTRAINT "actors_type_check" CHECK ("type" IN ('person', 'group', 'persona'))
    `);
    await queryRunner.query(`
      CREATE TABLE "personas" (
        "actor_id" uuid NOT NULL,
        "owner_actor_id" uuid NOT NULL,
        "group_actor_id" uuid NOT NULL,
        "owner_visible_to" text NOT NULL DEFAULT 'moderators',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz,
        CONSTRAINT "personas_pkey" PRIMARY KEY ("actor_id"),
        CONSTRAINT "personas_owner_visible_to_check"
          CHECK ("owner_visible_to" IN ('members', 'moderators')),
        CONSTRAINT "personas_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "personas_owner_actor_id_fkey"
          FOREIGN KEY ("owner_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "personas_group_actor_id_fkey"
          FOREIGN KEY ("group_actor_id") REFERENCES "groups" ("actor_id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "personas_group_actor_id_owner_actor_id_idx" ON "personas" ("group_actor_id", "owner_actor_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "personas_owner_actor_id_idx" ON "personas" ("owner_actor_id")`,
    );
    await queryRunner.query(`
      ALTER TABLE "posts"
        ADD COLUMN "posted_by_actor_id" uuid,
        ADD CONSTRAINT "posts_posted_by_actor_id_fkey"
          FOREIGN KEY ("posted_by_actor_id") REFERENCES "actors" ("id") ON DELETE SET NULL,
        ADD CONSTRAINT "posts_posted_by_check"
          CHECK ("posted_by_actor_id" IS NULL OR "posted_by_actor_id" <> "author_actor_id")
    `);
    await queryRunner.query(
      `CREATE INDEX "posts_posted_by_actor_id_idx" ON "posts" ("posted_by_actor_id")`,
    );
    await queryRunner.query(`
      ALTER TABLE "groups"
        ADD COLUMN "personas_allowed" boolean NOT NULL DEFAULT true,
        ADD COLUMN "pinned_post_id" uuid,
        ADD CONSTRAINT "groups_pinned_post_id_fkey"
          FOREIGN KEY ("pinned_post_id") REFERENCES "posts" ("id") ON DELETE SET NULL
    `);
    await queryRunner.query(
      `CREATE INDEX "groups_pinned_post_id_idx" ON "groups" ("pinned_post_id")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "groups_pinned_post_id_idx"`);
    await queryRunner.query(`
      ALTER TABLE "groups"
        DROP CONSTRAINT "groups_pinned_post_id_fkey",
        DROP COLUMN "pinned_post_id",
        DROP COLUMN "personas_allowed"
    `);
    await queryRunner.query(`DROP INDEX "posts_posted_by_actor_id_idx"`);
    await queryRunner.query(`
      ALTER TABLE "posts"
        DROP CONSTRAINT "posts_posted_by_check",
        DROP CONSTRAINT "posts_posted_by_actor_id_fkey",
        DROP COLUMN "posted_by_actor_id"
    `);
    await queryRunner.query(`DROP TABLE "personas"`);
    // What personas wrote goes with them (posts' authors cascade).
    await queryRunner.query(`DELETE FROM "actors" WHERE "type" = 'persona'`);
    await queryRunner.query(`
      ALTER TABLE "actors"
        DROP CONSTRAINT "actors_type_check",
        ADD CONSTRAINT "actors_type_check" CHECK ("type" IN ('person', 'group'))
    `);
  }
}
