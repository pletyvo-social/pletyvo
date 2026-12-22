import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Every table whose key is an id of its own. */
const TABLES = [
  'actors',
  'blocked_domains',
  'blocks',
  'conversation_keys',
  'conversations',
  'follows',
  'group_members',
  'media',
  'message_attachments',
  'messages',
  'moderation_actions',
  'notifications',
  'photo_albums',
  'posts',
  'push_subscriptions',
  'sticker_packs',
  'stickers',
  'users',
];

/**
 * The database makes the id of a row inserted without one: a UUIDv7, as
 * the app's `newId()`, which stays for an id needed before the INSERT.
 */
export class IdDefaults1799400000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    for (const table of TABLES)
      await q.query(
        `ALTER TABLE ${table} ALTER COLUMN id SET DEFAULT uuidv7();`,
      );
  }

  async down(q: QueryRunner) {
    for (const table of TABLES)
      await q.query(`ALTER TABLE ${table} ALTER COLUMN id DROP DEFAULT;`);
  }
}
