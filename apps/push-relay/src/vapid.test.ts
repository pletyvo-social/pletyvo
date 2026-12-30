import { createPrivateKey, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generateVAPIDKeys, getVapidHeaders } from 'web-push';
import { signedBy } from './vapid.ts';

const RELAY = 'https://push.example.org';
const NOW = Date.now();
const SECOND = Math.floor(NOW / 1000);
const DAY = 24 * 60 * 60;

const server = generateVAPIDKeys();
const other = generateVAPIDKeys();

/** What the backend sends. */
function sent(
  { audience = RELAY, expires }: { audience?: string; expires?: number } = {},
  keys = server,
): string {
  return getVapidHeaders(
    audience,
    'mailto:admin@example.org',
    keys.publicKey,
    keys.privateKey,
    'aes128gcm',
    expires,
  ).Authorization;
}

const encode = (part: unknown) =>
  Buffer.from(typeof part === 'string' ? part : JSON.stringify(part)).toString(
    'base64url',
  );

/** A token with any content, signed as it should be. */
function made(claims: unknown, header: unknown = { typ: 'JWT', alg: 'ES256' }) {
  const point = Buffer.from(server.publicKey, 'base64url');
  const key = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: point.toString('base64url', 1, 33),
      y: point.toString('base64url', 33),
      d: server.privateKey,
    },
    format: 'jwk',
  });
  const content = `${encode(header)}.${encode(claims)}`;
  const signature = sign('sha256', Buffer.from(content), {
    key,
    dsaEncoding: 'ieee-p1363',
  });
  return `${content}.${signature.toString('base64url')}`;
}
const header = (token: string, key = server.publicKey) =>
  `vapid t=${token}, k=${key}`;
const good = { aud: RELAY, exp: SECOND + 60, sub: 'mailto:a@example.org' };

describe('signedBy', () => {
  it('names the server that signed a push', () => {
    expect(signedBy(sent(), RELAY, NOW)).toBe(server.publicKey);
    expect(signedBy(sent({}, other), RELAY, NOW)).toBe(other.publicKey);
    // The test's own tokens are good ones: what follows changes one thing each.
    expect(signedBy(header(made(good)), RELAY, NOW)).toBe(server.publicKey);
  });

  it('reads the header as RFC 8292 writes it', () => {
    const token = made(good);
    for (const written of [
      `vapid t=${token},k=${server.publicKey}`,
      `vapid k=${server.publicKey}, t=${token}`,
      `VAPID t=${token} , k=${server.publicKey}`,
    ]) {
      expect(signedBy(written, RELAY, NOW), written).toBe(server.publicKey);
    }
  });

  it('refuses a token made for another address', () => {
    for (const audience of [
      'https://push.example.org:8443',
      'http://push.example.org',
      'https://fcm.googleapis.com',
    ]) {
      expect(signedBy(sent({ audience }), RELAY, NOW), audience).toBeNull();
    }
    expect(signedBy(header(made({ ...good, aud: '' })), RELAY, NOW)).toBeNull();
    expect(signedBy(header(made({ exp: good.exp })), RELAY, NOW)).toBeNull();
  });

  it('refuses a token that ended, or that would last over a day', () => {
    const expiring = (exp: unknown) =>
      signedBy(header(made({ ...good, exp })), RELAY, NOW);
    expect(expiring(SECOND - 1)).toBeNull();
    expect(expiring(SECOND + DAY - 1)).toBe(server.publicKey);
    expect(expiring(SECOND + DAY + 60)).toBeNull();
    expect(expiring(undefined)).toBeNull();
    expect(expiring(String(good.exp))).toBeNull();

    const token = sent();
    expect(signedBy(token, RELAY, NOW + 11 * 60 * 60 * 1000)).not.toBeNull();
    expect(signedBy(token, RELAY, NOW + 13 * 60 * 60 * 1000)).toBeNull();
  });

  it('refuses a signature that is not the key’s', () => {
    const token = made(good);
    const [head, claims, signature] = token.split('.') as [
      string,
      string,
      string,
    ];
    const flipped = Buffer.from(signature, 'base64url');
    flipped[40]! ^= 1;
    for (const changed of [
      `${head}.${claims}.${flipped.toString('base64url')}`,
      `${head}.${claims}.${signature.slice(0, 40)}`,
      `${head}.${claims}.`,
      `${head}.${claims}`,
      `${head}.${encode({ ...good, exp: good.exp + 1 })}.${signature}`,
      `${token}.${signature}`,
    ]) {
      expect(signedBy(header(changed), RELAY, NOW), changed).toBeNull();
    }
    // Signed by one server, sent under the key of another.
    expect(signedBy(header(token, other.publicKey), RELAY, NOW)).toBeNull();
  });

  it('refuses a token that names another way to sign', () => {
    const none = `${encode({ typ: 'JWT', alg: 'none' })}.${encode(good)}.`;
    expect(signedBy(header(none), RELAY, NOW)).toBeNull();
    for (const alg of ['none', 'HS256', undefined]) {
      expect(signedBy(header(made(good, { alg })), RELAY, NOW)).toBeNull();
    }
  });

  it('refuses what is no VAPID header, without failing', () => {
    const token = made(good);
    const offCurve = Buffer.alloc(65, 1);
    offCurve[0] = 4;
    for (const written of [
      undefined,
      '',
      'vapid',
      `Bearer ${token}`,
      `Bearer t=${token}, k=${server.publicKey}`,
      `vapid t=${token}`,
      `vapid k=${server.publicKey}`,
      header(token, 'AAAA'),
      header(token, offCurve.toString('base64url')),
      header(made('not JSON')),
      header(made(null)),
      header(made(good, 'not JSON')),
      header('..'),
    ]) {
      expect(signedBy(written, RELAY, NOW), String(written)).toBeNull();
    }
  });
});
