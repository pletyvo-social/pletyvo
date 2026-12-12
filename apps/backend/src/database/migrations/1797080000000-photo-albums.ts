import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Photo albums (src/albums): a person's albums, and the photos in each, one
 * album per photo. A photo taken out of its album is attached nowhere, so
 * the media cleanup deletes it.
 */
export class PhotoAlbums1797080000000 implements MigrationInterface {
  name = 'PhotoAlbums1797080000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "photo_albums" (
        "id" uuid NOT NULL,
        "owner_actor_id" uuid NOT NULL,
        "title" text NOT NULL,
        "description" text,
        "cover_media_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "photo_albums_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "photo_albums_title_check" CHECK (char_length("title") BETWEEN 1 AND 100),
        CONSTRAINT "photo_albums_description_check"
          CHECK (char_length("description") BETWEEN 1 AND 500),
        CONSTRAINT "photo_albums_owner_actor_id_fkey"
          FOREIGN KEY ("owner_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "photo_albums_cover_media_id_fkey"
          FOREIGN KEY ("cover_media_id") REFERENCES "media" ("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "photo_albums_owner_actor_id_idx" ON "photo_albums" ("owner_actor_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "photo_albums_cover_media_id_idx" ON "photo_albums" ("cover_media_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "album_photos" (
        "media_id" uuid NOT NULL,
        "album_id" uuid NOT NULL,
        "caption" text,
        "added_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "album_photos_pkey" PRIMARY KEY ("media_id"),
        CONSTRAINT "album_photos_caption_check" CHECK (char_length("caption") BETWEEN 1 AND 500),
        CONSTRAINT "album_photos_media_id_fkey"
          FOREIGN KEY ("media_id") REFERENCES "media" ("id") ON DELETE CASCADE,
        CONSTRAINT "album_photos_album_id_fkey"
          FOREIGN KEY ("album_id") REFERENCES "photo_albums" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "album_photos_album_id_added_at_idx" ON "album_photos" ("album_id", "added_at")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "album_photos"`);
    await queryRunner.query(`DROP TABLE "photo_albums"`);
  }
}
