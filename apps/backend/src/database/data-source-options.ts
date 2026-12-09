import type { DataSourceOptions } from 'typeorm';
import type { Env } from '../config/env.schema.js';

export type DbEnv = Pick<
  Env,
  'DB_HOST' | 'DB_PORT' | 'DB_USER' | 'DB_PASSWORD' | 'DB_NAME' | 'DB_SSL'
>;

/**
 * Connection and migration settings, one definition for DatabaseModule, the
 * TypeORM CLI (data-source.ts) and the test setup, so they can't drift apart.
 */
export function dataSourceOptions(env: DbEnv): DataSourceOptions {
  return {
    type: 'postgres',
    host: env.DB_HOST,
    port: env.DB_PORT,
    username: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    ssl: env.DB_SSL,
    // The schema is whatever src/database/migrations builds; TypeORM never alters it on its own.
    synchronize: false,
    migrations: [`${import.meta.dirname}/migrations/*{.js,.ts}`],
  };
}
