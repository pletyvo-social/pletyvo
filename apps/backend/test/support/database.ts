import { existsSync } from 'node:fs';
import pg from 'pg';
import { DataSource } from 'typeorm';
import {
  dataSourceOptions,
  type DbEnv,
} from '../../src/database/data-source-options.js';
import { databaseConfig } from '../../src/database/database.config.js';

/** Loads .env (if any) without overriding variables already set, as ConfigModule does. */
export function loadEnv(): void {
  if (!existsSync('.env')) return;
  const before = { ...process.env };
  process.loadEnvFile('.env');
  Object.assign(process.env, before);
}

/**
 * The connection from .env (`DB_*`), validated as the app does. Its database
 * is only used to create and drop the test databases.
 * Copy .env.example to .env and run `pnpm db:up` first.
 */
export function adminDbEnv(): DbEnv {
  loadEnv();
  return databaseConfig();
}

/** Runs one statement on its own connection (CREATE/DROP DATABASE can't run in a transaction). */
export async function execute(env: DbEnv, sql: string): Promise<void> {
  const client = new pg.Client({
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    ssl: env.DB_SSL,
  });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** The app's own options, on another database: migrations from src/database/migrations. */
export function migrationDataSource(env: DbEnv, database: string): DataSource {
  return new DataSource({
    ...dataSourceOptions({ ...env, DB_NAME: database }),
    logging: false,
  });
}
