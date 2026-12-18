import { hkdfSync } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';

/**
 * A 32-byte key for one purpose, derived from JWT_ACCESS_KEY (HKDF-SHA256,
 * no salt, the purpose as info), so a feature needs no secret of its own.
 * Each purpose gets a key of its own. A new JWT_ACCESS_KEY changes them
 * all: sign-up codes already mailed stop working, and the daily counts of
 * sign-up emails start again.
 */
export function derivedKey(
  config: ConfigService<Env, true>,
  purpose: string,
): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      config.get('JWT_ACCESS_KEY', { infer: true }),
      '',
      purpose,
      32,
    ),
  );
}
