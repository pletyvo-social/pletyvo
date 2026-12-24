import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Posts and comments people write in groups of other servers, by the id
 * the writer's server gave each before it sent it: on the group's server,
 * so one sent again is posted once; on the writer's, so it takes words of
 * its own people from the group's server only when it sent them.
 */
export class RelayedWrites1799900000000 implements MigrationInterface {
  name = 'RelayedWrites1799900000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "relayed_writes" (
        "actor_id" uuid NOT NULL,
        "draft_id" uuid NOT NULL,
        "group_actor_id" uuid NOT NULL,
        "post_uri" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "relayed_writes_pkey" PRIMARY KEY ("actor_id", "draft_id"),
        CONSTRAINT "relayed_writes_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "relayed_writes_group_actor_id_fkey"
          FOREIGN KEY ("group_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "relayed_writes_group_actor_id_idx"
        ON "relayed_writes" ("group_actor_id")
    `);
    await queryRunner.query(`
      CREATE INDEX "relayed_writes_post_uri_idx" ON "relayed_writes" ("post_uri")
    `);
    await queryRunner.query(`
      CREATE INDEX "relayed_writes_created_at_idx"
        ON "relayed_writes" ("created_at")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "relayed_writes"`);
  }
}
