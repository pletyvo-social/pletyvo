import { randomBytes } from 'node:crypto';
import { afterAll, inject } from 'vitest';
import { databaseUrl, execute, loadEnv } from './database.js';

// Each test file gets its own migrated database, a copy of the run's
// template, so files running in parallel never see each other's rows.
// Runs before the test file is imported: AppModule then reads this URL.
loadEnv();
const adminUrl = inject('adminDatabaseUrl');
const database = `pletyvo_test_${randomBytes(8).toString('hex')}`;
await execute(
  adminUrl,
  `CREATE DATABASE "${database}" TEMPLATE "${inject('templateDatabase')}"`,
);
process.env.DATABASE_URL = databaseUrl(adminUrl, database);

afterAll(async () => {
  await execute(adminUrl, `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
});
