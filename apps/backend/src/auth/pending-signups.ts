import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { Clock } from '../common/clock.js';
import { REDIS } from '../common/redis.js';
import { LOCALES } from '../i18n/locales.js';
import { SignupCodes } from './signup-code.js';
import {
  CODE_TTL_MS,
  MAX_SENDS,
  MAX_WRONG_TRIES,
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

/**
 * What `checkCode()` found: `ok` hands the sign-up to this caller alone
 * (it is gone from Redis); `invalid` counted a wrong try (`tries`, this one
 * included); `expired` compared nothing (too many tries, or the code's
 * time is over); `gone` there is no such sign-up, or its hour is over.
 */
export type CodeCheck =
  | { result: 'ok'; signup: PendingSignup }
  | { result: 'invalid'; tries: number }
  | { result: 'expired' }
  | { result: 'gone' };

/**
 * Decides a code in one step, so guesses sent at once can't be compared
 * against a count read before the others were added. ARGV: now, the
 * guess, max wrong tries, sign-up lifetime, then the code of each send
 * (1, 2, ...): only the latest send's counts. A sign-up for a taken
 * address takes no code: it never got one.
 */
const CHECK_CODE = `
local f = redis.call('HMGET', KEYS[1], 'wrongTries', 'codeExpiresAt',
  'createdAt', 'emailTaken', 'sends')
if not f[1] then return {'gone'} end
local now = tonumber(ARGV[1])
if now > tonumber(f[3]) + tonumber(ARGV[4]) then return {'gone'} end
if tonumber(f[1]) >= tonumber(ARGV[3]) or now > tonumber(f[2]) then
  return {'expired'}
end
if f[4] == 'false' and ARGV[2] == ARGV[4 + tonumber(f[5])] then
  local all = redis.call('HGETALL', KEYS[1])
  redis.call('DEL', KEYS[1])
  return {'ok', all}
end
return {'invalid', redis.call('HINCRBY', KEYS[1], 'wrongTries', 1)}
`;

/**
 * A new code (the next send), unless the last one went out less than the
 * cooldown ago or the sign-up has sent all it may; answers with the
 * sign-up as this change left it. ARGV: now, cooldown, max sends, code
 * lifetime, sign-up lifetime.
 */
const REPLACE_CODE = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 'gone' end
local now = tonumber(ARGV[1])
local last = tonumber(redis.call('HGET', KEYS[1], 'lastSentAt'))
local sends = tonumber(redis.call('HGET', KEYS[1], 'sends'))
local createdAt = tonumber(redis.call('HGET', KEYS[1], 'createdAt'))
if now < last + tonumber(ARGV[2]) then return 'too-soon' end
if sends >= tonumber(ARGV[3]) then return 'limit' end
local expires = math.min(now + tonumber(ARGV[4]), createdAt + tonumber(ARGV[5]))
redis.call('HSET', KEYS[1], 'codeIssuedAt', now, 'codeExpiresAt', expires,
  'wrongTries', 0, 'sends', sends + 1, 'lastSentAt', now)
return redis.call('HGETALL', KEYS[1])
`;

/**
 * Sign-ups waiting for their emailed code (REQUIRE_EMAIL_CONFIRMATION), in
 * Redis, so nothing is in the database before the address is confirmed.
 * One hash per sign-up, `signup:<id>`, gone an hour after it began (the
 * TTL; `get()` also checks the time with `Clock`). It holds no code:
 * `SignupCodes` works each one out from the id and the send number. Every change that
 * depends on what is stored is one atomic step: parallel guesses can't
 * get past the wrong-try limit, nor resends send two codes, nor one
 * sign-up be finished twice.
 */
@Injectable()
export class PendingSignups {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly clock: Clock,
    private readonly codes: SignupCodes,
  ) {}

  /** A sign-up at its first send: `SignupCodes.codeFor(id, 1)` is its code. */
  async create(details: PendingSignupDetails): Promise<PendingSignup> {
    const id = randomBytes(16).toString('base64url');
    const now = this.clock.now();
    const signup: PendingSignup = {
      id,
      ...details,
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

  /** Checks a guess, counts it when wrong, and takes the sign-up when right. */
  async checkCode(id: string, code: string): Promise<CodeCheck> {
    const answer = codeCheckAnswer.parse(
      await this.redis.eval(
        CHECK_CODE,
        1,
        key(id),
        this.clock.now(),
        code,
        MAX_WRONG_TRIES,
        SIGNUP_TTL_MS,
        ...Array.from({ length: MAX_SENDS }, (_, i) =>
          this.codes.codeFor(id, i + 1),
        ),
      ),
    );
    switch (answer[0]) {
      case 'ok':
        return { result: 'ok', signup: parseFields(id, answer[1]) };
      case 'invalid':
        return { result: 'invalid', tries: answer[1] };
      default:
        return { result: answer[0] };
    }
  }

  /**
   * The next send, whose code replaces the last one: the sign-up as it left
   * it, or null when the sign-up is gone.
   */
  async replaceCode(
    id: string,
  ): Promise<PendingSignup | 'too-soon' | 'limit' | null> {
    const result = replaceAnswer.parse(
      await this.redis.eval(
        REPLACE_CODE,
        1,
        key(id),
        this.clock.now(),
        RESEND_COOLDOWN_MS,
        MAX_SENDS,
        CODE_TTL_MS,
        SIGNUP_TTL_MS,
      ),
    );
    if (result === 'too-soon' || result === 'limit') return result;
    if (result === 'gone') return null;
    return parseFields(id, result);
  }

  /** Puts a taken sign-up back, for its remaining time (after a failure). */
  async restore(signup: PendingSignup): Promise<void> {
    await this.write(signup);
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

/** REPLACE_CODE's reply: a word, or the hash's fields and values. */
const replaceAnswer = z.union([
  z.enum(['too-soon', 'limit', 'gone']),
  z.array(z.string()),
]);

/** A sign-up from HGETALL's flat [field, value, ...] reply. */
function parseFields(id: string, flat: string[]): PendingSignup {
  const stored = Object.fromEntries(
    Array.from({ length: flat.length / 2 }, (_, i) => [
      flat[2 * i],
      flat[2 * i + 1],
    ]),
  );
  return { id, ...pendingSignupSchema.parse(stored) };
}

/** CHECK_CODE's reply, as ioredis gives it. */
const codeCheckAnswer = z.union([
  z.tuple([z.literal('ok'), z.array(z.string())]),
  z.tuple([z.literal('invalid'), z.number().int()]),
  z.tuple([z.enum(['expired', 'gone'])]),
]);

function key(id: string): string {
  return `signup:${id}`;
}
