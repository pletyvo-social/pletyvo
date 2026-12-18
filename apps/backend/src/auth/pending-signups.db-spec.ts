import { Redis } from 'ioredis';
import type { ConfigService } from '@nestjs/config';
import type { Clock } from '../common/clock.js';
import type { Env } from '../config/env.schema.js';
import { PendingSignups } from './pending-signups.js';
import { SignupCodes } from './signup-code.js';

const MINUTE = 60_000;
const codes = new SignupCodes({
  get: () => 'a'.repeat(32),
} as unknown as ConfigService<Env, true>);
/** The code a sign-up's send number `send` mails. */
const code = (id: string, send = 1) => codes.codeFor(id, send);
const wrong = (right: string) =>
  String((Number(right) + 1) % 1_000_000).padStart(6, '0');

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
    signups = new PendingSignups(redis, { now: () => now } as Clock, codes);
  });

  it('keeps every detail, and neither the code nor anything to guess it from', async () => {
    const created = await signups.create(details);
    expect(created.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(created).toMatchObject({
      ...details,
      codeIssuedAt: now,
      codeExpiresAt: now + 10 * MINUTE,
      wrongTries: 0,
      sends: 1,
      lastSentAt: now,
      createdAt: now,
    });
    expect(await signups.get(created.id)).toEqual(created);
    const stored = await redis.hgetall(`signup:${created.id}`);
    expect(Object.keys(stored).sort()).toEqual([
      'codeExpiresAt',
      'codeIssuedAt',
      'createdAt',
      'email',
      'emailTaken',
      'lastSentAt',
      'locale',
      'passwordHash',
      'sends',
      'username',
      'wrongTries',
    ]);
    expect(Object.values(stored)).not.toContain(code(created.id));
    const ttl = await redis.pttl(`signup:${created.id}`);
    expect(ttl).toBeGreaterThan(59 * MINUTE);
    expect(ttl).toBeLessThanOrEqual(60 * MINUTE);
  });

  it('remembers that the address already had an account', async () => {
    const created = await signups.create({ ...details, emailTaken: true });
    expect((await signups.get(created.id))?.emailTaken).toBe(true);
  });

  it('forgets a sign-up an hour after it began', async () => {
    const { id } = await signups.create(details);
    now += 60 * MINUTE;
    expect(await signups.get(id)).not.toBeNull();
    now += 1;
    expect(await signups.get(id)).toBeNull();
    expect(await signups.get('nope_nope_nope_nope_no')).toBeNull();
  });

  it('compares at most 5 guesses sent at once, then refuses even the right code', async () => {
    const { id } = await signups.create(details);
    // Sent in this order on one connection, so Redis runs them in this order.
    const results = await Promise.all([
      ...Array.from({ length: 20 }, () =>
        signups.checkCode(id, wrong(code(id))),
      ),
      signups.checkCode(id, code(id)),
    ]);
    expect(results.slice(0, 5)).toEqual(
      [1, 2, 3, 4, 5].map((tries) => ({ result: 'invalid', tries })),
    );
    expect(new Set(results.slice(5).map((r) => r.result))).toEqual(
      new Set(['expired']),
    );
    expect((await signups.get(id))?.wrongTries).toBe(5);
  });

  it('takes the sign-up away for the right code, once', async () => {
    const created = await signups.create(details);
    const results = await Promise.all([
      signups.checkCode(created.id, code(created.id)),
      signups.checkCode(created.id, code(created.id)),
    ]);
    expect(results).toEqual([
      { result: 'ok', signup: created },
      { result: 'gone' },
    ]);
    expect(await signups.get(created.id)).toBeNull();

    await signups.restore(created);
    expect(await signups.get(created.id)).toEqual(created);
  });

  it('calls a code past its 10 minutes expired, and an hour-old or unknown sign-up gone', async () => {
    const { id } = await signups.create(details);
    now += 10 * MINUTE + 1;
    expect(await signups.checkCode(id, code(id))).toEqual({
      result: 'expired',
    });
    now += 50 * MINUTE;
    expect(await signups.checkCode(id, code(id))).toEqual({ result: 'gone' });
    expect(await signups.checkCode('nope_nope_nope_nope_no', '004213')).toEqual(
      { result: 'gone' },
    );
    expect(await redis.exists('signup:nope_nope_nope_nope_no')).toBe(0);
  });

  it('takes no code for an address that already has an account', async () => {
    const { id } = await signups.create({ ...details, emailTaken: true });
    expect(await signups.checkCode(id, code(id))).toEqual({
      result: 'invalid',
      tries: 1,
    });
  });

  it('replaces the code at most once a minute, and up to 5 sends', async () => {
    const { id } = await signups.create(details);
    await signups.checkCode(id, wrong(code(id)));
    now += 59_000;
    expect(await signups.replaceCode(id)).toBe('too-soon');

    now += MINUTE;
    const replaced = await signups.replaceCode(id);
    expect(replaced).toMatchObject({
      codeIssuedAt: now,
      codeExpiresAt: now + 10 * MINUTE,
      wrongTries: 0,
      sends: 2,
      lastSentAt: now,
    });
    for (const sends of [3, 4, 5]) {
      now += MINUTE;
      expect(await signups.replaceCode(id)).toMatchObject({ id, sends });
    }
    now += MINUTE;
    expect(await signups.replaceCode(id)).toBe('limit');
    expect((await signups.get(id))?.sends).toBe(5);
    expect(await signups.replaceCode('nope_nope_nope_nope_no')).toBeNull();
  });

  it('lets two resends at once make only one new code', async () => {
    const { id } = await signups.create(details);
    now += MINUTE;
    const results = await Promise.all([
      signups.replaceCode(id),
      signups.replaceCode(id),
    ]);
    expect(results.filter((r) => r === 'too-soon')).toHaveLength(1);
    expect((await signups.get(id))?.sends).toBe(2);
  });

  it('never lets a code outlive its sign-up', async () => {
    const { id, createdAt } = await signups.create(details);
    now += 55 * MINUTE;
    const replaced = await signups.replaceCode(id);
    expect(replaced).toMatchObject({ codeExpiresAt: createdAt + 60 * MINUTE });
  });

  it('takes the code of the latest send only', async () => {
    const { id } = await signups.create(details);
    now += MINUTE;
    await signups.replaceCode(id);
    expect(await signups.checkCode(id, code(id, 1))).toEqual({
      result: 'invalid',
      tries: 1,
    });
    expect(await signups.checkCode(id, code(id, 2))).toMatchObject({
      result: 'ok',
    });
  });
});
