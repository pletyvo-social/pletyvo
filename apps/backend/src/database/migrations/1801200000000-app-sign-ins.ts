import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * refresh_tokens.client: whose sign-in a token belongs to. The web app's
 * are rotated by the authentication package, the phone app's by
 * `AppSignIns`, under rules of their own. Every sign-in from before is the
 * web's.
 */
export class AppSignIns1801200000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
ALTER TABLE refresh_tokens
  ADD COLUMN client text NOT NULL DEFAULT 'web',
  ADD CONSTRAINT refresh_tokens_client_check CHECK (client IN ('web', 'app'));
`);
  }

  async down(q: QueryRunner) {
    await q.query(`ALTER TABLE refresh_tokens DROP COLUMN client;`);
  }
}
