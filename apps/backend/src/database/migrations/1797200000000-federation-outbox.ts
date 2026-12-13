import { PostgresOutboxStore } from '@nestjs/outbox/postgres';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The store's schema: its default, which the app keeps (outbox.module.ts). */
const OUTBOX_SCHEMA = 'nest_outbox';

/**
 * The outbox of what is sent to other servers (src/database/outbox.module.ts,
 * src/federation/federation-outbox.ts): @nestjs/outbox's PostgresOutboxStore
 * keeps the messages waiting to be handed to Fedify, those it gave up on
 * (dead letters) and its consumers' inbox in a schema of its own,
 * nest_outbox. This creates that schema with the package's own SQL, at the
 * version this release of the package needs (1), pinned here so a later
 * package can't change what this migration did: the store runs with
 * `migrate: false`, and its schema changes only through migrations, as the
 * rest of the database does. Its tables are the package's: their names,
 * keys and columns (times in epoch milliseconds, ids as text) are what the
 * store reads and writes, so they don't follow this project's conventions,
 * and no entity maps them. `down` drops the schema, and with it whatever
 * was still waiting to be sent.
 */
export class FederationOutbox1797200000000 implements MigrationInterface {
  name = 'FederationOutbox1797200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      PostgresOutboxStore.migrationSql({
        schema: OUTBOX_SCHEMA,
        from: 0,
        to: 1,
      }),
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP SCHEMA "${OUTBOX_SCHEMA}" CASCADE`);
  }
}
