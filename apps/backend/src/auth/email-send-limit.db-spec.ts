import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { EmailSendLimit } from './email-send-limit.js';

describe('EmailSendLimit (Redis)', () => {
  let redis: Redis;
  let limit: EmailSendLimit;

  beforeAll(() => {
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      keyPrefix: process.env.REDIS_PREFIX,
    });
    limit = new EmailSendLimit(
      redis,
      new ConfigService({ JWT_ACCESS_KEY: 'k'.repeat(32) }),
    );
  });
  afterAll(() => redis.quit());

  it('lets 10 code emails a day go to one address, however it is spelled', async () => {
    const spellings = [
      'grace@example.org',
      ' Grace@Example.org ',
      'GRACE@EXAMPLE.ORG',
    ];
    for (let i = 0; i < 10; i++)
      expect(await limit.take(spellings[i % 3])).toBe(true);
    expect(await limit.take('grace@example.org')).toBe(false);
    expect(await limit.take('other@example.org')).toBe(true);
  });

  it('keeps no address in Redis, and forgets the count after a day', async () => {
    await limit.take('linus@example.org');
    const keys = await redis.keys(`${process.env.REDIS_PREFIX}signup-mails:*`);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key).not.toContain('@');
      expect(key).not.toContain('linus');
      const ttl = await redis.ttl(key.slice(process.env.REDIS_PREFIX!.length));
      expect(ttl).toBeGreaterThan(24 * 3600 - 60);
      expect(ttl).toBeLessThanOrEqual(24 * 3600);
    }
  });
});
