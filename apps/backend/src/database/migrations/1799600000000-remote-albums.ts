import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Albums of people on other Pletyvo servers, kept here as their server
 * lists them (RemotePeopleService): an album by its id there
 * (`photo_albums.source_id`, one row per owner and id), where the copy of
 * its cover came from (`cover_source`), so it is copied again only when it
 * changes there, and each photo by the id of its picture there
 * (`album_photos.source_id`, once per album). Null for albums here.
 */
export class RemoteAlbums1799600000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
ALTER TABLE photo_albums
  ADD COLUMN source_id uuid,
  ADD COLUMN cover_source text,
  ADD CONSTRAINT photo_albums_owner_source_key UNIQUE (owner_actor_id, source_id);
ALTER TABLE album_photos
  ADD COLUMN source_id uuid,
  ADD CONSTRAINT album_photos_album_source_key UNIQUE (album_id, source_id);
`);
  }

  async down(q: QueryRunner) {
    await q.query(`
ALTER TABLE album_photos
  DROP CONSTRAINT album_photos_album_source_key,
  DROP COLUMN source_id;
ALTER TABLE photo_albums
  DROP CONSTRAINT photo_albums_owner_source_key,
  DROP COLUMN cover_source,
  DROP COLUMN source_id;
`);
  }
}
