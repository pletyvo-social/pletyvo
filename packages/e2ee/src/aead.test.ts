import { describe, expect, it } from 'vitest';
import { hkdf, open, seal } from './aead.js';
import { utf8 } from './bytes.js';
import { codeOf, counting, flip, hex, unhex } from './testing.js';

describe('hkdf', () => {
  it('matches RFC 5869 test case 1 (SHA-256)', () => {
    const okm = hkdf(
      unhex('0b'.repeat(22)),
      unhex('000102030405060708090a0b0c'),
      unhex('f0f1f2f3f4f5f6f7f8f9'),
      42,
    );
    expect(hex(okm)).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    );
  });

  it('gives 32 bytes unless told otherwise', () => {
    expect(hkdf(counting(32), new Uint8Array(0), utf8('x'))).toHaveLength(32);
  });
});

describe('seal and open', () => {
  const key = counting(32, 7);
  const aad = utf8('bound to this');

  it('round trips, with a 12-byte nonce in front and a 16-byte tag behind', async () => {
    const sealed = await seal(key, utf8('hello'), aad);
    expect(sealed).toHaveLength(12 + 5 + 16);
    expect(await open(key, sealed, aad)).toEqual(utf8('hello'));
  });

  it('never seals the same way twice', async () => {
    expect(await seal(key, utf8('hello'), aad)).not.toEqual(
      await seal(key, utf8('hello'), aad),
    );
  });

  it('refuses another key, other associated data and a changed byte', async () => {
    const sealed = await seal(key, utf8('hello'), aad);
    expect(await codeOf(() => open(counting(32, 8), sealed, aad))).toBe(
      'decrypt_failed',
    );
    expect(await codeOf(() => open(key, sealed, utf8('other')))).toBe(
      'decrypt_failed',
    );
    for (const index of [0, 12, sealed.length - 1]) {
      expect(await codeOf(() => open(key, flip(sealed, index), aad))).toBe(
        'decrypt_failed',
      );
    }
    expect(await codeOf(() => open(key, sealed.slice(0, 27), aad))).toBe(
      'decrypt_failed',
    );
  });

  it('wants a 32-byte key', async () => {
    expect(await codeOf(() => seal(counting(16), utf8('x'), aad))).toBe(
      'invalid_input',
    );
    expect(await codeOf(() => open(counting(16), counting(40), aad))).toBe(
      'invalid_input',
    );
  });
});
