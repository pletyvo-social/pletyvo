import { createECDH, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { open, type Phone, seal } from './address.ts';

const KEY = randomBytes(32);

function phone(bytes = 32, sandbox = false): Phone {
  return {
    deviceToken: randomBytes(bytes).toString('hex'),
    serverKey: createECDH('prime256v1').generateKeys('base64url'),
    sandbox,
  };
}

const BASE64URL =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

describe('address', () => {
  it('opens what it sealed', () => {
    for (const bytes of [32, 33, 34, 100]) {
      for (const sandbox of [false, true]) {
        const one = phone(bytes, sandbox);
        expect(open(seal(one, KEY), KEY)).toEqual(one);
      }
    }
  });

  it('gives a phone another address each time, and shows nothing of it', () => {
    const one = phone();
    const sealed = seal(one, KEY);
    expect(seal(one, KEY)).not.toBe(sealed);
    const bytes = Buffer.from(sealed, 'base64url');
    expect(bytes.includes(Buffer.from(one.deviceToken, 'hex'))).toBe(false);
    expect(bytes.includes(Buffer.from(one.serverKey, 'base64url'))).toBe(false);
  });

  it('opens none that was changed', () => {
    for (const bytes of [32, 33, 34]) {
      const sealed = seal(phone(bytes), KEY);
      for (let at = 0; at < sealed.length; at++) {
        // The next letter, so at the end only bits that stand for nothing.
        const other = BASE64URL[(BASE64URL.indexOf(sealed[at]!) + 1) % 64]!;
        const changed = sealed.slice(0, at) + other + sealed.slice(at + 1);
        expect(open(changed, KEY), `character ${at}`).toBeNull();
      }
    }
  });

  it('opens none of another relay, and nothing that is no address', () => {
    const sealed = seal(phone(), KEY);
    expect(open(sealed, randomBytes(32))).toBeNull();
    for (const text of [
      '',
      'AQ',
      sealed.slice(0, -4),
      `${sealed}AAAA`,
      `${sealed}=`,
      ` ${sealed}`,
      `${sealed}%00`,
      'A'.repeat(100_000),
    ]) {
      expect(open(text, KEY), text.slice(0, 20)).toBeNull();
    }
  });

  it('keeps an address short, also for the longest device token', () => {
    expect(seal(phone(100), KEY).length).toBeLessThan(400);
  });
});
