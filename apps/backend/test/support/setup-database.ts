import { randomBytes } from 'node:crypto';
import { afterAll, inject } from 'vitest';
import { adminDbEnv, execute } from './database.js';

// Each test file gets its own migrated database, a copy of the run's
// template, so files running in parallel never see each other's rows.
// Runs before the test file is imported: AppModule then reads DB_NAME.
const admin = adminDbEnv();
// A throwaway signing key when .env has none (CI): never a real secret.
process.env.JWT_ACCESS_KEY ||= randomBytes(32).toString('base64');
const database = `pletyvo_test_${randomBytes(8).toString('hex')}`;
await execute(
  admin,
  `CREATE DATABASE "${database}" TEMPLATE "${inject('templateDatabase')}"`,
);
process.env.DB_NAME = database;

afterAll(async () => {
  await execute(admin, `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
});
