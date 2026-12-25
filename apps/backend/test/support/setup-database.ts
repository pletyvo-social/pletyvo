import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, inject } from 'vitest';
import { adminDbEnv, execute } from './database.js';
import { deleteRedisKeys } from './redis.js';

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

// Uploads go to a directory of the file's own, on the local disk, whatever
// .env says: tests never write to a real bucket.
const mediaDir = await mkdtemp(join(tmpdir(), 'pletyvo-media-'));
process.env.MEDIA_STORAGE = 'local';
process.env.MEDIA_DIR = mediaDir;
process.env.MEDIA_PUBLIC_URL = '';
process.env.MEDIA_WORK_DIR = `${mediaDir}/work`;

// Federation's cache and queue under a prefix of the file's own, in the
// Redis from .env: files never take each other's queued activities.
const redisPrefix = `pletyvo_test:${randomBytes(8).toString('hex')}:`;
process.env.REDIS_PREFIX = redisPrefix;

afterAll(async () => {
  await execute(admin, `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  await rm(mediaDir, { recursive: true, force: true });
  await deleteRedisKeys(redisPrefix);
});
