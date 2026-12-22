import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * blocked_domains: the servers this one doesn't talk to, by domain (a rule
 * covers its domain and every name under it) or by IP address. Starts with
 * `ru`, which covers every server in that zone.
 */
export class BlockedDomains1799300000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
CREATE TABLE blocked_domains (
  id uuid NOT NULL,
  domain text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT blocked_domains_pkey PRIMARY KEY (id),
  CONSTRAINT blocked_domains_domain_key UNIQUE (domain)
);
INSERT INTO blocked_domains (id, domain) VALUES ('019b4a3c-5e00-7000-8000-000000000001', 'ru');
`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE blocked_domains;`);
  }
}
