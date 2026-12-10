import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * profiles, profile_appearance and profile_settings (src/profiles), with a
 * row in each for every local person already registered. The avatar and
 * cover ids move from actors to profile_appearance.
 */
export class Profiles1796843637368 implements MigrationInterface {
  name = 'Profiles1796843637368';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "profiles" (
        "actor_id" uuid NOT NULL,
        "links" jsonb NOT NULL DEFAULT '[]',
        "location" text,
        "birth_date" date,
        "birth_date_visibility" text NOT NULL DEFAULT 'only_me',
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "profiles_pkey" PRIMARY KEY ("actor_id"),
        CONSTRAINT "profiles_links_check"
          CHECK (jsonb_typeof("links") = 'array' AND jsonb_array_length("links") <= 4),
        CONSTRAINT "profiles_location_check" CHECK (char_length("location") BETWEEN 1 AND 100),
        CONSTRAINT "profiles_birth_date_visibility_check"
          CHECK ("birth_date_visibility" IN ('only_me', 'signed_in', 'everyone')),
        CONSTRAINT "profiles_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "profile_appearance" (
        "actor_id" uuid NOT NULL,
        "accent" text NOT NULL DEFAULT 'sand',
        "cover_pattern" text NOT NULL DEFAULT 'weave',
        "avatar_media_id" uuid,
        "cover_media_id" uuid,
        "layout" jsonb NOT NULL DEFAULT '{"sections": ["about", "links", "groups", "wall"]}',
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "profile_appearance_pkey" PRIMARY KEY ("actor_id"),
        CONSTRAINT "profile_appearance_accent_check"
          CHECK ("accent" IN ('sand', 'oak', 'grey_wood', 'beige')),
        CONSTRAINT "profile_appearance_cover_pattern_check"
          CHECK ("cover_pattern" IN ('weave', 'stripes', 'none')),
        CONSTRAINT "profile_appearance_layout_check" CHECK (jsonb_typeof("layout") = 'object'),
        CONSTRAINT "profile_appearance_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "profile_settings" (
        "actor_id" uuid NOT NULL,
        "profile_visibility" text NOT NULL DEFAULT 'everyone',
        "wall_policy" text NOT NULL DEFAULT 'owner_only',
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "profile_settings_pkey" PRIMARY KEY ("actor_id"),
        CONSTRAINT "profile_settings_profile_visibility_check"
          CHECK ("profile_visibility" IN ('everyone', 'signed_in')),
        CONSTRAINT "profile_settings_wall_policy_check"
          CHECK ("wall_policy" IN ('owner_only', 'signed_in')),
        CONSTRAINT "profile_settings_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);

    const localPeople = `SELECT "id" FROM "actors" WHERE "type" = 'person' AND "domain" IS NULL`;
    await queryRunner.query(
      `INSERT INTO "profiles" ("actor_id") ${localPeople}`,
    );
    await queryRunner.query(
      `INSERT INTO "profile_settings" ("actor_id") ${localPeople}`,
    );
    // Every local actor keeps its avatar and cover, groups included.
    await queryRunner.query(`
      INSERT INTO "profile_appearance" ("actor_id", "avatar_media_id", "cover_media_id")
      SELECT "id", "avatar_media_id", "cover_media_id" FROM "actors" WHERE "domain" IS NULL
    `);
    await queryRunner.query(
      `ALTER TABLE "actors" DROP COLUMN "avatar_media_id", DROP COLUMN "cover_media_id"`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "actors" ADD "avatar_media_id" uuid, ADD "cover_media_id" uuid`,
    );
    await queryRunner.query(`
      UPDATE "actors" a SET "avatar_media_id" = p."avatar_media_id", "cover_media_id" = p."cover_media_id"
      FROM "profile_appearance" p WHERE p."actor_id" = a."id"
    `);
    await queryRunner.query(`DROP TABLE "profile_settings"`);
    await queryRunner.query(`DROP TABLE "profile_appearance"`);
    await queryRunner.query(`DROP TABLE "profiles"`);
  }
}
