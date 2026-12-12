import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * push_subscriptions (src/notifications): a browser's Web Push
 * subscription, one per sign-in (refresh token family).
 */
export class PushSubscriptions1796930000000 implements MigrationInterface {
  name = 'PushSubscriptions1796930000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "push_subscriptions" (
        "id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "session_family_id" text NOT NULL,
        "endpoint" text NOT NULL,
        "p256dh" text NOT NULL,
        "auth" text NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "last_success_at" timestamptz,
        "failure_count" integer NOT NULL DEFAULT 0,
        CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "push_subscriptions_endpoint_key" UNIQUE ("endpoint"),
        CONSTRAINT "push_subscriptions_session_family_id_key" UNIQUE ("session_family_id"),
        CONSTRAINT "push_subscriptions_failure_count_check" CHECK ("failure_count" >= 0),
        CONSTRAINT "push_subscriptions_user_id_fkey"
          FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "push_subscriptions_user_id_idx" ON "push_subscriptions" ("user_id")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "push_subscriptions"`);
  }
}
