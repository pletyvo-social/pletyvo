import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { Clock } from '../common/clock.js';
import { REDIS } from '../common/redis.js';
import { LOCALES } from '../i18n/locales.js';
import { hashSignupCode } from './signup-code.js';
import {
  CODE_TTL_MS,
  MAX_SENDS,
  RESEND_COOLDOWN_MS,
  SIGNUP_TTL_MS,
} from './signup-limits.js';

/** A sign-up waiting for its code. Times are epoch ms from `Clock`. */
const pendingSignupSchema = z.object({
  email: z.string(),
  username: z.string(),
  locale: z.enum(LOCALES),
  passwordHash: z.string(),
  emailTaken: z.stringbool(),
  codeHash: z.string(),
  codeIssuedAt: z.coerce.number(),
  codeExpiresAt: z.coerce.number(),
  wrongTries: z.coerce.number(),
  sends: z.coerce.number(),
  lastSentAt: z.coerce.number(),
  createdAt: z.coerce.number(),
});
export type PendingSignup = z.infer<typeof pendingSignupSchema> & {
  id: string;
};

export interface PendingSignupDetails {
  /** Already normalized: trimmed, lower-cased. */
  email: string;
  username: string;
  locale: PendingSignup['locale'];
  passwordHash: string;
  /**
   * The address already has an account: the sign-up answers like any other,
   * so it doesn't tell, but it can't finish, and its emails say so.
   */
  emailTaken: boolean;
}

/** Adds a wrong try only to a sign-up that exists (HINCRBY alone would make one). */
const ADD_WRONG_TRY = `
if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end
return redis.call('HINCRBY', KEYS[1], 'wrongTries', 1)
`;

/**
 * A new code, unless the last one went out less than the cooldown ago or
 * the sign-up has sent all it may. ARGV: now, codeHash, cooldown, max
 * sends, code lifetime, sign-up lifetime.
 */
const REPLACE_CODE = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 'gone' end
local now = tonumber(ARGV[1])
local last = tonumber(redis.call('HGET', KEYS[1], 'lastSentAt'))
local sends = tonumber(redis.call('HGET', KEYS[1], 'sends'))
local createdAt = tonumber(redis.call('HGET', KEYS[1], 'createdAt'))
if now < last + tonumber(ARGV[3]) then return 'too-soon' end
if sends >= tonumber(ARGV[4]) then return 'limit' end
local expires = math.min(now + tonumber(ARGV[5]), createdAt + tonumber(ARGV[6]))
redis.call('HSET', KEYS[1], 'codeHash', ARGV[2], 'codeIssuedAt', now,
  'codeExpiresAt', expires, 'wrongTries', 0, 'sends', sends + 1,
  'lastSentAt', now)
return 'ok'
`;

/**
 * Sign-ups waiting for their emailed code (REQUIRE_EMAIL_CONFIRMATION), in
 * Redis, so nothing is in the database before the address is confirmed.
 * One hash per sign-up, `signup:<id>`, gone an hour after it began (the
 * TTL; `get()` also checks the time with `Clock`). Every change that
 * depends on what is stored is one atomic step: parallel requests can't
 * add tries unseen, send two codes, or take one sign-up twice.
 */
@Injectable()
export class PendingSignups {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly clock: Clock,
  ) {}

  async create(
    details: PendingSignupDetails,
    code: string,
  ): Promise<PendingSignup> {
    const id = randomBytes(16).toString('base64url');
    const now = this.clock.now();
    const signup: PendingSignup = {
      id,
      ...details,
      codeHash: hashSignupCode(id, code),
      codeIssuedAt: now,
      codeExpiresAt: now + CODE_TTL_MS,
      wrongTries: 0,
      sends: 1,
      lastSentAt: now,
      createdAt: now,
    };
    await this.write(signup);
    return signup;
  }

  /** Null when there is none, or its hour is over. */
  async get(id: string): Promise<PendingSignup | null> {
    const stored = await this.redis.hgetall(key(id));
    if (Object.keys(stored).length === 0) return null;
    const signup = { id, ...pendingSignupSchema.parse(stored) };
    if (this.clock.now() > signup.createdAt + SIGNUP_TTL_MS) return null;
    return signup;
  }

  /** The tries so far, this one included; null when the sign-up is gone. */
  async addWrongTry(id: string): Promise<number | null> {
    const tries = Number(await this.redis.eval(ADD_WRONG_TRY, 1, key(id)));
    return tries < 0 ? null : tries;
  }

  /** A new code that replaces the last one; null when the sign-up is gone. */
  async replaceCode(
    id: string,
    code: string,
  ): Promise<PendingSignup | 'too-soon' | 'limit' | null> {
    const result = await this.redis.eval(
      REPLACE_CODE,
      1,
      key(id),
      this.clock.now(),
      hashSignupCode(id, code),
      RESEND_COOLDOWN_MS,
      MAX_SENDS,
      CODE_TTL_MS,
      SIGNUP_TTL_MS,
    );
    if (result === 'too-soon' || result === 'limit') return result;
    if (result === 'gone') return null;
    return this.get(id);
  }

  /** Removes the sign-up; true for the one caller that removed it. */
  async take(id: string): Promise<boolean> {
    return (await this.redis.del(key(id))) === 1;
  }

  /** Puts a taken sign-up back, for its remaining time (after a failure). */
  async restore(signup: PendingSignup): Promise<void> {
    await this.write(signup);
  }

  /** Whether send number `send` is still the sign-up's latest code. */
  async isCurrentSend(id: string, send: number): Promise<boolean> {
    return (await this.redis.hget(key(id), 'sends')) === String(send);
  }

  private async write({ id, ...fields }: PendingSignup): Promise<void> {
    const left = fields.createdAt + SIGNUP_TTL_MS - this.clock.now();
    const results = await this.redis
      .multi()
      .hset(key(id), { ...fields, emailTaken: String(fields.emailTaken) })
      .pexpire(key(id), Math.max(left, 1))
      .exec();
    const failed = results?.find(([error]) => error)?.[0];
    if (failed) throw failed;
  }
}

function key(id: string): string {
  return `signup:${id}`;
}
