/** What sign-up, sign-in and refresh answer: the refresh token is in an HttpOnly cookie. */
export type AccessToken = { accessToken: string; expiresIn: number }

/** Refreshed this long before it expires, so a request in flight doesn't outlive it. */
const EARLY_MS = 30_000

let current: { token: string; expiresAt: number } | null = null
const signedOutListeners = new Set<() => void>()

/**
 * Keeps the access token in memory only (never localStorage): a reload
 * forgets it, and the refresh cookie gets a new one.
 */
export function signedIn({ accessToken, expiresIn }: AccessToken): void {
  current = { token: accessToken, expiresAt: Date.now() + expiresIn * 1000 - EARLY_MS }
}

/** The access token while it's still good, else null. */
export function accessToken(): string | null {
  return current && current.expiresAt > Date.now() ? current.token : null
}

/** The sign-in has ended (refresh refused): tells `RequireSession` to send the person to /login. */
export function clearSession(): void {
  current = null
  for (const listener of signedOutListeners) listener()
}

export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener)
  return () => signedOutListeners.delete(listener)
}
