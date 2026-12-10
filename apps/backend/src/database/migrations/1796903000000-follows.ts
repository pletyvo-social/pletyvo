import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * follows (src/follows): who follows whom, between actors local or remote.
 * Federation fills it with remote people following local ones.
 */
export class Follows1796903000000 implements MigrationInterface {
  name = 'Follows1796903000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "follows" (
        "id" uuid NOT NULL,
        "follower_actor_id" uuid NOT NULL,
        "followed_actor_id" uuid NOT NULL,
        "status" text NOT NULL DEFAULT 'pending',
        "uri" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "follows_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "follows_follower_actor_id_followed_actor_id_key"
          UNIQUE ("follower_actor_id", "followed_actor_id"),
        CONSTRAINT "follows_status_check" CHECK ("status" IN ('pending', 'accepted')),
        CONSTRAINT "follows_not_self_check"
          CHECK ("follower_actor_id" <> "followed_actor_id"),
        CONSTRAINT "follows_follower_actor_id_fkey"
          FOREIGN KEY ("follower_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "follows_followed_actor_id_fkey"
          FOREIGN KEY ("followed_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "follows_followed_actor_id_status_idx"
        ON "follows" ("followed_actor_id", "status")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "follows"`);
  }
}
