import type { MigrationInterface, QueryRunner } from 'typeorm';

/** users: local accounts, 1:1 with a person actor (src/users/user.entity.ts). */
export class Users1796841965099 implements MigrationInterface {
  name = 'Users1796841965099';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "users" (
        "id" uuid NOT NULL,
        "actor_id" uuid NOT NULL,
        "email" text NOT NULL,
        "password_hash" text NOT NULL,
        "email_verified_at" timestamptz,
        "locale" text NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "disabled_at" timestamptz,
        CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "users_actor_id_key" UNIQUE ("actor_id"),
        CONSTRAINT "users_email_key" UNIQUE ("email"),
        CONSTRAINT "users_email_check" CHECK ("email" = lower("email")),
        CONSTRAINT "users_locale_check" CHECK ("locale" IN ('en', 'uk')),
        CONSTRAINT "users_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE RESTRICT
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "users"`);
  }
}
