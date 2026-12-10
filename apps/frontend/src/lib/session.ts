/** What sign-up, sign-in and refresh answer: the refresh token is in an HttpOnly cookie. */
export type AccessToken = { accessToken: string; expiresIn: number }

/** Refreshed this long before it expires, so a request in flight doesn't outlive it. */
const EARLY_MS = 30_000

/** Why a sign-in is over: it ended on its own (expired, revoked), or the person signed out. */
export type SignOutReason = 'ended' | 'signedOut'

let current: { token: string; expiresAt: number } | null = null
const signedOutListeners = new Set<(reason: SignOutReason) => void>()

/** The app's other tabs: signing out in one signs them all out. */
const tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('pletyvo:session')
tabs?.addEventListener('message', (e: MessageEvent) => {
  if (e.data === 'signedOut') end('signedOut')
})

function end(reason: SignOutReason) {
  current = null
  for (const listener of signedOutListeners) listener(reason)
}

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

/**
 * The sign-in is over: tells `RequireSession` to send the person to /login.
 * After `signedOut`, the app's other tabs follow.
 */
export function clearSession(reason: SignOutReason = 'ended'): void {
  end(reason)
  if (reason === 'signedOut') tabs?.postMessage('signedOut')
}

export function onSignedOut(listener: (reason: SignOutReason) => void): () => void {
  signedOutListeners.add(listener)
  return () => signedOutListeners.delete(listener)
}
