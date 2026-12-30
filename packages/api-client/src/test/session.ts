import { vi } from 'vitest'
import { refreshSession } from '../api'
import { signedIn } from '../session'

/*
 * Test support for the account a tab is for (../session.ts). Only
 * `*.test.ts` files import it; the apps never do.
 */

/** An access token as the server signs it, for the account `sub`: base64url parts, no padding. */
export function tokenFor(sub: string) {
  const part = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub, iat: 1765500000 })}.signature`
}

/**
 * Someone signed in as Taras in another tab, and this tab, Olena's, found
 * out at its last refresh. Gives the stubbed fetch, called once by then.
 * The test undoes it with `clearSession()` and `vi.unstubAllGlobals()`.
 */
export async function signedInElsewhere() {
  signedIn({ accessToken: tokenFor('olena'), expiresIn: 0 })
  const fetch = vi.fn(async () => new Response(JSON.stringify({ accessToken: tokenFor('taras'), expiresIn: 900 })))
  vi.stubGlobal('fetch', fetch)
  await refreshSession().catch(() => {})
  return fetch
}
