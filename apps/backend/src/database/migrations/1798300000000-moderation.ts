import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Moderation by the server's administrators (src/moderation).
 *
 * users: `role` (`admin` opens the Moderation page), and a block for a
 * while (`blocked_until`, with the reason the person reads at sign-in). A
 * ban stays `disabled_at`.
 *
 * moderation_actions: an append-only log of what administrators did, with
 * the reason. The app writes it and never reads it to decide anything. It
 * points at an actor, so groups can be its targets later; later migrations
 * extend the list of actions.
 */
export class Moderation1798300000000 implements MigrationInterface {
  name = 'Moderation1798300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN "role" text NOT NULL DEFAULT 'user',
        ADD COLUMN "blocked_until" timestamptz,
        ADD COLUMN "block_reason" text,
        ADD CONSTRAINT "users_role_check" CHECK ("role" IN ('user', 'admin')),
        ADD CONSTRAINT "users_block_check" CHECK (
          ("blocked_until" IS NULL) = ("block_reason" IS NULL)
          AND ("block_reason" IS NULL OR char_length("block_reason") BETWEEN 1 AND 500)
        )
    `);
    await queryRunner.query(`
      CREATE TABLE "moderation_actions" (
        "id" uuid NOT NULL,
        "action" text NOT NULL,
        "target_actor_id" uuid NOT NULL,
        "moderator_actor_id" uuid,
        "reason" text,
        "ends_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "moderation_actions_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "moderation_actions_action_check"
          CHECK ("action" IN ('block', 'unblock', 'ban', 'unban', 'verify', 'unverify')),
        CONSTRAINT "moderation_actions_block_check"
          CHECK ("action" <> 'block' OR ("reason" IS NOT NULL AND "ends_at" IS NOT NULL)),
        CONSTRAINT "moderation_actions_target_actor_id_fkey"
          FOREIGN KEY ("target_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "moderation_actions_moderator_actor_id_fkey"
          FOREIGN KEY ("moderator_actor_id") REFERENCES "actors" ("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "moderation_actions_target_created_idx" ON "moderation_actions" ("target_actor_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX "moderation_actions_moderator_actor_id_idx" ON "moderation_actions" ("moderator_actor_id")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "moderation_actions"`);
    await queryRunner.query(`
      ALTER TABLE "users"
        DROP CONSTRAINT "users_block_check",
        DROP CONSTRAINT "users_role_check",
        DROP COLUMN "block_reason",
        DROP COLUMN "blocked_until",
        DROP COLUMN "role"
    `);
  }
}
