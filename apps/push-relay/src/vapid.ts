import { createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';

/** A token may be good for a day at most (RFC 8292). */
const DAY_MS = 24 * 60 * 60 * 1000;

const headerSchema = z.object({ alg: z.literal('ES256') });
const claimsSchema = z.object({ aud: z.string(), exp: z.number() });

/** The JSON in one part of a token; null when there is none. */
function read(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString());
  } catch {
    return null;
  }
}

/** Whether `point`, an uncompressed P-256 point, signed `content` (ES256). */
function isSignature(
  signature: string,
  content: string,
  point: Buffer,
): boolean {
  try {
    const key = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.toString('base64url', 1, 33),
        y: point.toString('base64url', 33),
      },
      format: 'jwk',
    });
    return verify(
      'sha256',
      Buffer.from(content),
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    );
  } catch {
    // Not a point on the curve.
    return false;
  }
}

/**
 * Which server sent a push (RFC 8292, VAPID): its public key, base64url.
 * Null unless `authorization` holds that key and a token it signed for
 * `audience` (the relay's own origin), good at `now` (milliseconds).
 */
export function signedBy(
  authorization: string | undefined,
  audience: string,
  now: number,
): string | null {
  if (!authorization || !/^vapid /i.test(authorization)) return null;
  const token = /[ ,]t=([\w.-]+)/.exec(authorization)?.[1];
  const key = /[ ,]k=([\w-]+)/.exec(authorization)?.[1];
  if (!token || !key) return null;

  const [header, claims, signature, ...rest] = token.split('.');
  if (!header || !claims || !signature || rest.length > 0) return null;
  if (!headerSchema.safeParse(read(header)).success) return null;
  const { data } = claimsSchema.safeParse(read(claims));
  if (data?.aud !== audience) return null;
  const left = data.exp * 1000 - now;
  if (left <= 0 || left > DAY_MS) return null;

  const point = Buffer.from(key, 'base64url');
  return isSignature(signature, `${header}.${claims}`, point)
    ? point.toString('base64url')
    : null;
}
