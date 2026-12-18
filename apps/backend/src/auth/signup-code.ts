import { createHmac, hkdfSync } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';

/**
 * The 6-digit codes of sign-ups: each send of a sign-up has its own,
 * worked out from the sign-up's id and the send's number with a key that
 * comes from JWT_ACCESS_KEY (no new secret). So nothing in Redis holds a
 * code, or a hash to guess one from: not the sign-up, not the mail job.
 * The worker works the code out again to mail it; a check compares the
 * code of the sign-up's latest send.
 */
@Injectable()
export class SignupCodes {
  private readonly key: Buffer;

  constructor(config: ConfigService<Env, true>) {
    this.key = Buffer.from(
      hkdfSync(
        'sha256',
        config.get('JWT_ACCESS_KEY', { infer: true }),
        '',
        'pletyvo signup code',
        32,
      ),
    );
  }

  /** Six digits, leading zeros kept: what the person types. */
  codeFor(signupId: string, send: number): string {
    const digest = createHmac('sha256', this.key)
      .update(`${signupId}:${send}`)
      .digest();
    // 2^32 is no multiple of 10^6: the lowest codes come 0.02% more often.
    return (digest.readUInt32BE(0) % 1_000_000).toString().padStart(6, '0');
  }
}
