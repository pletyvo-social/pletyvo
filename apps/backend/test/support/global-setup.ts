import { randomBytes } from 'node:crypto';
import type { TestProject } from 'vitest/node';
import {
  databaseUrl,
  execute,
  loadEnv,
  migrationDataSource,
  migrations,
} from './database.js';

declare module 'vitest' {
  export interface ProvidedContext {
    /** A database the tests may connect to, to create and drop others. */
    adminDatabaseUrl: string;
    /** Migrated once per run; each test file gets a copy (`setup-database.ts`). */
    templateDatabase: string;
  }
}

/**
 * Relations (tables, views, indexes, sequences) and enum or domain types in
 * the public schema, except TypeORM's own `migrations` table and what belongs
 * to it.
 */
const LEFTOVERS = `
  SELECT c.relname AS name
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'i', 'S')
    AND c.oid <> 'migrations'::regclass
    AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = c.oid AND i.indrelid = 'migrations'::regclass)
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.refobjid = 'migrations'::regclass)
  UNION ALL
  SELECT t.typname
  FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
  WHERE n.nspname = 'public' AND t.typtype IN ('e', 'd')
`;

/**
 * Builds the template database for this run, and checks on the way that
 * every migration can be reverted: run all, revert all, run all again.
 */
export default async function setup(project: TestProject) {
  loadEnv();
  const adminUrl = process.env.DATABASE_URL;
  if (!adminUrl)
    throw new Error(
      'DATABASE_URL is not set: copy .env.example to .env and run `pnpm db:up`',
    );

  if (!migrations.length)
    throw new Error('No migrations found in src/migrations');

  const template = `pletyvo_test_template_${randomBytes(4).toString('hex')}`;
  await execute(adminUrl, `CREATE DATABASE "${template}"`);

  const drop = () =>
    execute(adminUrl, `DROP DATABASE IF EXISTS "${template}" WITH (FORCE)`);
  const dataSource = migrationDataSource(databaseUrl(adminUrl, template));
  try {
    await dataSource.initialize();
    const applied = await dataSource.runMigrations({ transaction: 'each' });
    for (let i = 0; i < applied.length; i++) {
      await dataSource.undoLastMigration({ transaction: 'each' });
    }
    const left = await dataSource.query<{ name: string }[]>(LEFTOVERS);
    if (left.length) {
      throw new Error(
        `Reverting every migration left these behind: ${left.map((row) => row.name).join(', ')}`,
      );
    }
    await dataSource.runMigrations({ transaction: 'each' });
  } catch (error) {
    if (dataSource.isInitialized) await dataSource.destroy();
    await drop();
    throw error;
  }
  await dataSource.destroy();

  project.provide('adminDatabaseUrl', adminUrl);
  project.provide('templateDatabase', template);

  return drop;
}
