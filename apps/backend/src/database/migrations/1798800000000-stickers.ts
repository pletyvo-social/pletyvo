import type { MigrationInterface, QueryRunner } from 'typeorm';
export class Stickers1798800000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
ALTER TABLE media DROP CONSTRAINT media_kind_check, ADD CONSTRAINT media_kind_check CHECK (kind IN ('avatar','cover','post_image','sticker'));
ALTER TABLE moderation_actions DROP CONSTRAINT moderation_actions_action_check, ADD CONSTRAINT moderation_actions_action_check CHECK (action IN ('block','unblock','ban','unban','verify','unverify','takedown_sticker_pack','takedown_sticker'));
CREATE TABLE sticker_packs (
id uuid NOT NULL,
owner_actor_id uuid NOT NULL,
name text NOT NULL,
visibility text NOT NULL,
created_at timestamptz NOT NULL DEFAULT now(),
updated_at timestamptz NOT NULL DEFAULT now(),
deleted_at timestamptz,
CONSTRAINT sticker_packs_pkey PRIMARY KEY (id),
CONSTRAINT sticker_packs_visibility_check CHECK (visibility IN ('public','friends','private','members')),
CONSTRAINT sticker_packs_owner_actor_id_fkey FOREIGN KEY (owner_actor_id) REFERENCES actors(id) ON DELETE CASCADE
);
CREATE TABLE stickers (
id uuid NOT NULL,
pack_id uuid NOT NULL,
media_id uuid NOT NULL,
position integer NOT NULL,
caption text,
created_at timestamptz NOT NULL DEFAULT now(),
removed_at timestamptz,
CONSTRAINT stickers_pkey PRIMARY KEY (id),
CONSTRAINT stickers_media_key UNIQUE(media_id),
CONSTRAINT stickers_pack_id_fkey FOREIGN KEY (pack_id) REFERENCES sticker_packs(id) ON DELETE CASCADE,
CONSTRAINT stickers_media_id_fkey FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE
);
CREATE TABLE sticker_collections (
actor_id uuid NOT NULL,
pack_id uuid NOT NULL,
position integer NOT NULL,
added_at timestamptz NOT NULL DEFAULT now(),
CONSTRAINT sticker_collections_pkey PRIMARY KEY (actor_id,pack_id),
CONSTRAINT sticker_collections_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES actors(id) ON DELETE CASCADE,
CONSTRAINT sticker_collections_pack_id_fkey FOREIGN KEY (pack_id) REFERENCES sticker_packs(id) ON DELETE CASCADE
);

CREATE INDEX sticker_packs_owner_idx ON sticker_packs(owner_actor_id) WHERE deleted_at IS NULL;
CREATE INDEX stickers_pack_idx ON stickers(pack_id);
ALTER TABLE posts ADD COLUMN sticker_id uuid CONSTRAINT posts_sticker_id_fkey REFERENCES stickers(id) ON DELETE SET NULL;
CREATE INDEX posts_sticker_idx ON posts(sticker_id);
`);
  }
  async down(q: QueryRunner) {
    await q.query(`
ALTER TABLE posts DROP COLUMN sticker_id;
DROP TABLE sticker_collections,stickers,sticker_packs;
DELETE FROM media WHERE kind='sticker';
DELETE FROM moderation_actions WHERE action IN ('takedown_sticker_pack','takedown_sticker');
ALTER TABLE media DROP CONSTRAINT media_kind_check, ADD CONSTRAINT media_kind_check CHECK (kind IN ('avatar','cover','post_image'));
ALTER TABLE moderation_actions DROP CONSTRAINT moderation_actions_action_check, ADD CONSTRAINT moderation_actions_action_check CHECK (action IN ('block','unblock','ban','unban','verify','unverify'));
`);
  }
}
