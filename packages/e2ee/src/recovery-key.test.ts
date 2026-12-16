import { describe, expect, it } from 'vitest';
import {
  formatRecoveryKey,
  generateRecoveryKey,
  parseRecoveryKey,
} from './recovery-key.js';
import { codeOf, counting, unhex } from './testing.js';
import vectors from './vectors.json' with { type: 'json' };

const key = counting(32, 0xff, -1);

describe('recovery key', () => {
  it('is 32 random bytes', () => {
    expect(generateRecoveryKey()).toHaveLength(32);
    expect(generateRecoveryKey()).not.toEqual(generateRecoveryKey());
  });

  it('is written as 14 groups of 4 Crockford characters', () => {
    expect(formatRecoveryKey(key)).toMatch(
      /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){13}$/,
    );
  });

  it('reads back what it wrote', () => {
    expect(parseRecoveryKey(formatRecoveryKey(key))).toEqual(key);
    const random = generateRecoveryKey();
    expect(parseRecoveryKey(formatRecoveryKey(random))).toEqual(random);
  });

  it('forgives case, spaces for dashes, and O, I and L typed for 0 and 1', () => {
    const text = formatRecoveryKey(key);
    expect(parseRecoveryKey(text.toLowerCase())).toEqual(key);
    expect(parseRecoveryKey(`  ${text.replaceAll('-', ' ')} `)).toEqual(key);
    expect(parseRecoveryKey(text.replaceAll('-', ''))).toEqual(key);
    expect(
      parseRecoveryKey(
        text.replaceAll('0', 'O').replaceAll('1', 'I').toLowerCase(),
      ),
    ).toEqual(key);
    expect(parseRecoveryKey(text.replaceAll('1', 'l'))).toEqual(key);
  });

  it('catches a typo anywhere', async () => {
    const text = formatRecoveryKey(key);
    for (const index of [0, 20, text.length - 1]) {
      const other = text[index] === '7' ? '8' : '7';
      const typo = text.slice(0, index) + other + text.slice(index + 1);
      expect(await codeOf(() => parseRecoveryKey(typo)), typo).toBe(
        'recovery_key_invalid',
      );
    }
  });

  it('refuses a missing group, a spare one, and characters outside the alphabet', async () => {
    const text = formatRecoveryKey(key);
    for (const wrong of [
      text.slice(5),
      `${text}-0000`,
      `U${text.slice(1)}`,
      '',
    ])
      expect(await codeOf(() => parseRecoveryKey(wrong)), wrong).toBe(
        'recovery_key_invalid',
      );
  });

  it('wants 32 bytes to write', async () => {
    expect(await codeOf(() => formatRecoveryKey(counting(31)))).toBe(
      'invalid_input',
    );
  });

  it('matches the fixed vector', () => {
    expect(formatRecoveryKey(unhex(vectors.recoveryKey.key))).toBe(
      vectors.recoveryKey.text,
    );
    expect(vectors.recoveryKey.key).toBe(
      'fffefdfcfbfaf9f8f7f6f5f4f3f2f1f0efeeedecebeae9e8e7e6e5e4e3e2e1e0',
    );
  });
});
