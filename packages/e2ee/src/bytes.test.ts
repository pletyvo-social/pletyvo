import { describe, expect, it } from 'vitest';
import {
  concat,
  encodeFields,
  equalBytes,
  fromBase64Url,
  randomBytes,
  toBase64Url,
  u32be,
  u64be,
  utf8,
  uuidBytes,
} from './bytes.js';
import { codeOf, counting, hex } from './testing.js';

describe('base64url', () => {
  it('round trips every length from 0 to 5, without padding or the base64 specials', () => {
    for (let length = 0; length <= 5; length++) {
      const bytes = counting(length, 0xf8);
      const text = toBase64Url(bytes);
      expect(text).not.toMatch(/[=+/]/);
      expect(fromBase64Url(text)).toEqual(bytes);
    }
    expect(toBase64Url(new Uint8Array([0xfb, 0xff]))).toBe('-_8');
  });

  it('round trips 40000 bytes', () => {
    const bytes = counting(40000, 3, 7);
    expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
  });

  it('refuses plain base64, padding, bad lengths and spare bits', async () => {
    for (const text of ['a+b', 'a/b', 'QQ==', 'A', 'QR', 'a b', 'é']) {
      expect(await codeOf(() => fromBase64Url(text)), text).toBe(
        'invalid_input',
      );
    }
  });
});

describe('fields', () => {
  it('prefixes each field with its length as 4 big-endian bytes', () => {
    expect(hex(encodeFields(utf8('ab'), new Uint8Array(0)))).toBe(
      '00000002616200000000',
    );
  });

  it('tells fields apart that would run together', () => {
    expect(encodeFields(utf8('ab'), utf8('c'))).not.toEqual(
      encodeFields(utf8('a'), utf8('bc')),
    );
  });

  it('writes numbers big-endian', () => {
    expect(hex(u32be(1))).toBe('00000001');
    expect(hex(u32be(0xfffefdfc))).toBe('fffefdfc');
    expect(hex(u64be(1797800000000))).toBe('000001a2953afa00');
  });

  it('refuses numbers that do not fit', async () => {
    expect(await codeOf(() => u32be(-1))).toBe('invalid_input');
    expect(await codeOf(() => u32be(2 ** 32))).toBe('invalid_input');
    expect(await codeOf(() => u32be(1.5))).toBe('invalid_input');
    expect(await codeOf(() => u64be(Number.NaN))).toBe('invalid_input');
  });
});

describe('uuidBytes', () => {
  it('reads the 16 bytes of a UUID, in either case', () => {
    expect(hex(uuidBytes('00112233-4455-6677-8899-aabbccddeeff'))).toBe(
      '00112233445566778899aabbccddeeff',
    );
    expect(uuidBytes('00112233-4455-6677-8899-AABBCCDDEEFF')).toEqual(
      uuidBytes('00112233-4455-6677-8899-aabbccddeeff'),
    );
  });

  it('refuses anything else', async () => {
    expect(await codeOf(() => uuidBytes('nope'))).toBe('invalid_input');
    expect(
      await codeOf(() => uuidBytes('00112233445566778899aabbccddeeff')),
    ).toBe('invalid_input');
  });
});

describe('bytes', () => {
  it('joins, compares and makes random bytes', () => {
    expect(hex(concat(utf8('a'), new Uint8Array(0), utf8('bc')))).toBe(
      '616263',
    );
    expect(equalBytes(utf8('abc'), utf8('abc'))).toBe(true);
    expect(equalBytes(utf8('abc'), utf8('abd'))).toBe(false);
    expect(equalBytes(utf8('abc'), utf8('ab'))).toBe(false);
    expect(randomBytes(32)).toHaveLength(32);
    expect(randomBytes(32)).not.toEqual(randomBytes(32));
  });
});
