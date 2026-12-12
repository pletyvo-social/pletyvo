/*
 * Test support for the account a tab is for (`lib/session.ts`). Only
 * `*.test.ts` files import it; the app never does.
 */

/** An access token as the server signs it, for the account `sub`: base64url parts, no padding. */
export function tokenFor(sub: string) {
  const part = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub, iat: 1765500000 })}.signature`
}
