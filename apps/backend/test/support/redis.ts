import { Redis } from 'ioredis';

/** REDIS_URL from the environment (.env, loaded by `adminDbEnv()`), or compose-dev's. */
function redisUrl(): string {
  return process.env.REDIS_URL || 'redis://localhost:6379';
}

/** Deletes every key under `prefix`: what a test file's app left in Redis. */
export async function deleteRedisKeys(prefix: string): Promise<void> {
  const redis = new Redis(redisUrl());
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(
        cursor,
        'MATCH',
        `${prefix}*`,
        'COUNT',
        500,
      );
      if (keys.length > 0) await redis.del(...keys);
      cursor = next;
    } while (cursor !== '0');
  } finally {
    await redis.quit();
  }
}
