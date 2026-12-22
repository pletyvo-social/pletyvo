import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What another server's actor document says about its avatar and cover
 * (`actors.icon_url`, `image_url`) and when it was read, and where our copies
 * of those pictures came from (`profile_appearance.*_source`), so a copy is
 * made again only when the address changes.
 */
export class RemoteActorPictures1799500000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
ALTER TABLE actors
  ADD COLUMN icon_url text,
  ADD COLUMN image_url text,
  ADD COLUMN document_read_at timestamptz;
ALTER TABLE profile_appearance
  ADD COLUMN avatar_source text,
  ADD COLUMN cover_source text;
`);
  }

  async down(q: QueryRunner) {
    await q.query(`
ALTER TABLE profile_appearance
  DROP COLUMN cover_source,
  DROP COLUMN avatar_source;
ALTER TABLE actors
  DROP COLUMN document_read_at,
  DROP COLUMN image_url,
  DROP COLUMN icon_url;
`);
  }
}
