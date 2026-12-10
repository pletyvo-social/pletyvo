import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * media (src/media), and the foreign keys that were waiting for it:
 * post_media.media_id and profile_appearance's avatar and cover. Ids that
 * point at nothing (there was no media table to point at) are dropped first.
 */
export class Media1796896846000 implements MigrationInterface {
  name = 'Media1796896846000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "media" (
        "id" uuid NOT NULL,
        "owner_actor_id" uuid NOT NULL,
        "kind" text NOT NULL,
        "mime" text NOT NULL,
        "width" integer NOT NULL,
        "height" integer NOT NULL,
        "size" integer NOT NULL,
        "blurhash" text,
        "alt_text" text,
        "storage_key" text,
        "remote_url" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "media_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "media_kind_check" CHECK ("kind" IN ('avatar', 'cover', 'post_image')),
        CONSTRAINT "media_storage_check"
          CHECK (("storage_key" IS NULL) <> ("remote_url" IS NULL)),
        CONSTRAINT "media_alt_text_check" CHECK (char_length("alt_text") <= 1500),
        CONSTRAINT "media_owner_actor_id_fkey"
          FOREIGN KEY ("owner_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "media_owner_actor_id_idx" ON "media" ("owner_actor_id")`,
    );
    await queryRunner.query(`
      CREATE INDEX "media_created_at_idx" ON "media" ("created_at")
        WHERE "storage_key" IS NOT NULL
    `);

    await queryRunner.query(`DELETE FROM "post_media"`);
    await queryRunner.query(`
      ALTER TABLE "post_media" ADD CONSTRAINT "post_media_media_id_fkey"
        FOREIGN KEY ("media_id") REFERENCES "media" ("id") ON DELETE CASCADE
    `);
    await queryRunner.query(
      `CREATE INDEX "post_media_media_id_idx" ON "post_media" ("media_id")`,
    );

    await queryRunner.query(
      `UPDATE "profile_appearance" SET "avatar_media_id" = NULL, "cover_media_id" = NULL`,
    );
    for (const column of ['avatar_media_id', 'cover_media_id']) {
      await queryRunner.query(`
        ALTER TABLE "profile_appearance" ADD CONSTRAINT "profile_appearance_${column}_fkey"
          FOREIGN KEY ("${column}") REFERENCES "media" ("id") ON DELETE SET NULL
      `);
      await queryRunner.query(`
        CREATE INDEX "profile_appearance_${column}_idx" ON "profile_appearance" ("${column}")
          WHERE "${column}" IS NOT NULL
      `);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The ids stay where they are, as they did before media existed.
    for (const column of ['avatar_media_id', 'cover_media_id']) {
      await queryRunner.query(`DROP INDEX "profile_appearance_${column}_idx"`);
      await queryRunner.query(
        `ALTER TABLE "profile_appearance" DROP CONSTRAINT "profile_appearance_${column}_fkey"`,
      );
    }
    await queryRunner.query(`DROP INDEX "post_media_media_id_idx"`);
    await queryRunner.query(
      `ALTER TABLE "post_media" DROP CONSTRAINT "post_media_media_id_fkey"`,
    );
    await queryRunner.query(`DROP TABLE "media"`);
  }
}
