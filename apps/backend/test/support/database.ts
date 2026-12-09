/// <reference types="vite/client" />
import { existsSync } from 'node:fs';
import pg from 'pg';
import { DataSource, type MigrationInterface } from 'typeorm';

/** Loads .env (if any) without overriding variables already set, as ConfigModule does. */
export function loadEnv(): void {
  if (!existsSync('.env')) return;
  const before = { ...process.env };
  process.loadEnvFile('.env');
  Object.assign(process.env, before);
}

/** `url` with its database name replaced. */
export function databaseUrl(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

/** Runs one statement on its own connection (CREATE/DROP DATABASE can't run in a transaction). */
export async function execute(url: string, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** Every migration class in src/migrations, compiled by Vite like the tests. */
export const migrations = Object.values(
  import.meta.glob<Record<string, new () => MigrationInterface>>(
    '../../src/migrations/*.ts',
    {
      eager: true,
    },
  ),
).flatMap((module) => Object.values(module));

export function migrationDataSource(url: string): DataSource {
  return new DataSource({ type: 'postgres', url, migrations, logging: false });
}
