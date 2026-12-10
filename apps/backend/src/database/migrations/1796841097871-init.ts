import type { MigrationInterface, QueryRunner } from 'typeorm';

/** actors and actor_keys: see src/actors/actor.entity.ts and docs/urls.md. */
export class Init1796841097871 implements MigrationInterface {
  name = 'Init1796841097871';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "actors" (
        "id" uuid NOT NULL,
        "type" text NOT NULL,
        "username" text,
        "domain" text,
        "uri" text NOT NULL,
        "inbox_url" text NOT NULL,
        "shared_inbox_url" text,
        "display_name" text,
        "summary" text,
        "avatar_media_id" uuid,
        "cover_media_id" uuid,
        "public_key_pem" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "actors_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "actors_uri_key" UNIQUE ("uri"),
        CONSTRAINT "actors_type_check" CHECK ("type" IN ('person', 'group')),
        CONSTRAINT "actors_domain_check" CHECK ("domain" = lower("domain")),
        CONSTRAINT "actors_local_username_check"
          CHECK ("domain" IS NOT NULL OR ("username" IS NOT NULL AND "username" ~ '^[a-z0-9_]{3,30}$'))
      )
    `);
    // One name per server, case ignored. coalesce: local actors have a NULL
    // domain, and NULLs never collide in a unique index.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "actors_username_domain_key"
        ON "actors" (lower("username"), coalesce("domain", ''))
    `);
    await queryRunner.query(`
      CREATE TABLE "actor_keys" (
        "actor_id" uuid NOT NULL,
        "algorithm" text NOT NULL,
        "public_key_pem" text NOT NULL,
        "private_key_pem" text NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "actor_keys_pkey" PRIMARY KEY ("actor_id", "algorithm"),
        CONSTRAINT "actor_keys_algorithm_check" CHECK ("algorithm" IN ('rsa', 'ed25519')),
        CONSTRAINT "actor_keys_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "actor_keys"`);
    await queryRunner.query(`DROP TABLE "actors"`);
  }
}
