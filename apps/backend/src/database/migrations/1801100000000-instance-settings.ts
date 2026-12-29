import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * instance_settings: what administrators set for the whole server in the
 * app, in one row (the check allows no other key). Starts with the server's
 * rules, which people accept when they sign up; no row, or no rules, means
 * none are published.
 */
export class InstanceSettings1801100000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
CREATE TABLE instance_settings (
  singleton boolean NOT NULL DEFAULT true,
  rules text[] NOT NULL DEFAULT '{}',
  CONSTRAINT instance_settings_pkey PRIMARY KEY (singleton),
  CONSTRAINT instance_settings_singleton_check CHECK (singleton)
);
`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE instance_settings;`);
  }
}
