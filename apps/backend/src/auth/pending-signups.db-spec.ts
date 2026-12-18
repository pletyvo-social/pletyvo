import { Redis } from 'ioredis';
import type { Clock } from '../common/clock.js';
import { PendingSignups } from './pending-signups.js';
import { hashSignupCode } from './signup-code.js';

const MINUTE = 60_000;

describe('PendingSignups (Redis)', () => {
  let redis: Redis;
  let now: number;
  let signups: PendingSignups;
  const details = {
    email: 'ada@example.org',
    username: 'ada',
    locale: 'en' as const,
    passwordHash: '$argon2id$v=19$m=1$x$y',
    emailTaken: false,
  };

  beforeAll(() => {
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      keyPrefix: process.env.REDIS_PREFIX,
    });
  });
  afterAll(() => redis.quit());
  beforeEach(() => {
    now = Date.parse('2026-12-18T10:00:00Z');
    signups = new PendingSignups(redis, { now: () => now } as Clock);
  });

  it('keeps every detail, and a hash of the code, not the code', async () => {
    const created = await signups.create(details, '004213');
    expect(created.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(created).toMatchObject({
      ...details,
      codeHash: hashSignupCode(created.id, '004213'),
      codeIssuedAt: now,
      codeExpiresAt: now + 10 * MINUTE,
      wrongTries: 0,
      sends: 1,
      lastSentAt: now,
      createdAt: now,
    });
    expect(await signups.get(created.id)).toEqual(created);
    const stored = await redis.hgetall(`signup:${created.id}`);
    expect(Object.values(stored)).not.toContain('004213');
    const ttl = await redis.pttl(`signup:${created.id}`);
    expect(ttl).toBeGreaterThan(59 * MINUTE);
    expect(ttl).toBeLessThanOrEqual(60 * MINUTE);
  });

  it('remembers that the address already had an account', async () => {
    const created = await signups.create(
      { ...details, emailTaken: true },
      '004213',
    );
    expect((await signups.get(created.id))?.emailTaken).toBe(true);
  });

  it('forgets a sign-up an hour after it began', async () => {
    const { id } = await signups.create(details, '004213');
    now += 60 * MINUTE;
    expect(await signups.get(id)).not.toBeNull();
    now += 1;
    expect(await signups.get(id)).toBeNull();
    expect(await signups.get('nope_nope_nope_nope_no')).toBeNull();
  });

  it('counts wrong tries without losing any, and not for a gone sign-up', async () => {
    const { id } = await signups.create(details, '004213');
    const counts = await Promise.all(
      Array.from({ length: 10 }, () => signups.addWrongTry(id)),
    );
    expect(counts.map(Number).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(await signups.addWrongTry('nope_nope_nope_nope_no')).toBeNull();
    expect(await redis.exists('signup:nope_nope_nope_nope_no')).toBe(0);
  });

  it('replaces the code at most once a minute, and up to 5 sends', async () => {
    const { id } = await signups.create(details, '000001');
    await signups.addWrongTry(id);
    now += 59_000;
    expect(await signups.replaceCode(id, '000002')).toBe('too-soon');

    now += MINUTE;
    const replaced = await signups.replaceCode(id, '000002');
    expect(replaced).toMatchObject({
      codeHash: hashSignupCode(id, '000002'),
      codeIssuedAt: now,
      codeExpiresAt: now + 10 * MINUTE,
      wrongTries: 0,
      sends: 2,
      lastSentAt: now,
    });
    for (const code of ['000003', '000004', '000005']) {
      now += MINUTE;
      expect(await signups.replaceCode(id, code)).toMatchObject({ id });
    }
    now += MINUTE;
    expect(await signups.replaceCode(id, '000006')).toBe('limit');
    expect((await signups.get(id))?.sends).toBe(5);
    expect(await signups.replaceCode('nope_nope_nope_nope_no', '1')).toBeNull();
  });

  it('lets two resends at once make only one new code', async () => {
    const { id } = await signups.create(details, '000001');
    now += MINUTE;
    const results = await Promise.all([
      signups.replaceCode(id, '000002'),
      signups.replaceCode(id, '000003'),
    ]);
    expect(results.filter((r) => r === 'too-soon')).toHaveLength(1);
    expect((await signups.get(id))?.sends).toBe(2);
  });

  it('never lets a code outlive its sign-up', async () => {
    const { id, createdAt } = await signups.create(details, '000001');
    now += 55 * MINUTE;
    const replaced = await signups.replaceCode(id, '000002');
    expect(replaced).toMatchObject({ codeExpiresAt: createdAt + 60 * MINUTE });
  });

  it('gives a sign-up to only one of two callers taking it at once', async () => {
    const created = await signups.create(details, '000001');
    const taken = await Promise.all([
      signups.take(created.id),
      signups.take(created.id),
    ]);
    expect(taken.filter(Boolean)).toHaveLength(1);
    expect(await signups.get(created.id)).toBeNull();

    await signups.restore(created);
    expect(await signups.get(created.id)).toEqual(created);
  });

  it('tells whether a send is still the current one', async () => {
    const { id } = await signups.create(details, '000001');
    expect(await signups.isCurrentSend(id, 1)).toBe(true);
    now += MINUTE;
    await signups.replaceCode(id, '000002');
    expect(await signups.isCurrentSend(id, 1)).toBe(false);
    expect(await signups.isCurrentSend(id, 2)).toBe(true);
    await signups.take(id);
    expect(await signups.isCurrentSend(id, 2)).toBe(false);
  });
});
