import { hkdfSync } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { derivedKey } from './derived-key.js';

const config = (key: string) =>
  ({ get: () => key }) as unknown as ConfigService<Env, true>;

describe('derivedKey', () => {
  it('gives each purpose its own 32-byte key from JWT_ACCESS_KEY', () => {
    const a = derivedKey(config('a'.repeat(32)), 'pletyvo signup code');
    expect(a).toHaveLength(32);
    expect(derivedKey(config('a'.repeat(32)), 'pletyvo signup code')).toEqual(
      a,
    );
    expect(
      derivedKey(config('a'.repeat(32)), 'pletyvo signup email limit'),
    ).not.toEqual(a);
    expect(
      derivedKey(config('b'.repeat(32)), 'pletyvo signup code'),
    ).not.toEqual(a);
  });

  it('keeps the keys made so far: HKDF-SHA256, no salt, the purpose as info', () => {
    const expected = Buffer.from(
      hkdfSync('sha256', 'a'.repeat(32), '', 'pletyvo signup code', 32),
    );
    expect(derivedKey(config('a'.repeat(32)), 'pletyvo signup code')).toEqual(
      expected,
    );
  });
});
