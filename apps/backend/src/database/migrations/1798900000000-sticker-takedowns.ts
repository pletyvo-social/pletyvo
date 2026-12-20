import type { MigrationInterface, QueryRunner } from 'typeorm';

export class StickerTakedowns1798900000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
DROP INDEX sticker_packs_owner_idx;
CREATE INDEX sticker_packs_owner_idx ON sticker_packs(owner_actor_id);
CREATE INDEX sticker_collections_pack_idx ON sticker_collections(pack_id);
CREATE TABLE pending_media_deletions (storage_key text CONSTRAINT pending_media_deletions_pkey PRIMARY KEY);
`);
  }

  async down(q: QueryRunner) {
    await q.query(`
DROP TABLE pending_media_deletions;
DROP INDEX sticker_collections_pack_idx;
DROP INDEX sticker_packs_owner_idx;
CREATE INDEX sticker_packs_owner_idx ON sticker_packs(owner_actor_id) WHERE deleted_at IS NULL;
`);
  }
}
