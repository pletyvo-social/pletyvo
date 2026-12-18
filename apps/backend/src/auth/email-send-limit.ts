import { createHmac, hkdfSync } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { REDIS } from '../common/redis.js';
import type { Env } from '../config/env.schema.js';
import { EMAIL_DAILY_LIMIT, EMAIL_LIMIT_WINDOW_S } from './signup-limits.js';

/**
 * At most EMAIL_DAILY_LIMIT sign-up code emails to one address per window,
 * across sign-ups: bounds mail bombing of an address and guessing at its
 * codes. The window starts at the first email. Keys hold a keyed hash of
 * the address, never the address; the key comes from JWT_ACCESS_KEY, so
 * no new secret.
 */
@Injectable()
export class EmailSendLimit {
  private readonly key: Buffer;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    config: ConfigService<Env, true>,
  ) {
    this.key = Buffer.from(
      hkdfSync(
        'sha256',
        config.get('JWT_ACCESS_KEY', { infer: true }),
        '',
        'pletyvo signup email limit',
        32,
      ),
    );
  }

  /** Counts one email to `email`; false when it is one too many. */
  async take(email: string): Promise<boolean> {
    const digest = createHmac('sha256', this.key)
      .update(email.trim().toLowerCase())
      .digest('hex');
    const key = `signup-mails:${digest}`;
    const results = await this.redis
      .multi()
      .incr(key)
      .expire(key, EMAIL_LIMIT_WINDOW_S, 'NX')
      .exec();
    const [error, count] = results![0];
    if (error) throw error;
    return Number(count) <= EMAIL_DAILY_LIMIT;
  }
}
