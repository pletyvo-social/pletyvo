/** What sign-up, sign-in and refresh answer: the refresh token is in an HttpOnly cookie. */
export type AccessToken = { accessToken: string; expiresIn: number }

/** Refreshed this long before it expires, so a request in flight doesn't outlive it. */
const EARLY_MS = 30_000

/** Why a sign-in is over: it ended on its own (expired, revoked), or the person signed out. */
export type SignOutReason = 'ended' | 'signedOut'

let current: { token: string; expiresAt: number } | null = null
/**
 * The account this tab is for (the `sub` of its tokens): set by a sign-in
 * here, or by the first token after a load. The tabs share the refresh
 * cookie, so after someone signs in as another account in another tab, a
 * refresh here brings that account's token: it isn't kept, `switched` is
 * set, and the tab drops its own token and gets no new one until it
 * reloads or signs in again.
 */
let account: string | null = null
let switched = false
/**
 * Which sign-in in this tab it is: a sign-in here and the end of one each
 * start the next. A request or a refresh begun in one checks it, so it
 * never ends in a later one, where it would act for another account.
 */
let generation = 0
/**
 * Whether this tab knows nobody is signed in: its last sign-in ended, or a
 * refresh said so. A page load knows nothing yet.
 */
let over = false
const signedOutListeners = new Set<(reason: SignOutReason) => void>()

/** The app's other tabs: signing out in one signs them all out. */
const tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('pletyvo:session')
tabs?.addEventListener('message', (e: MessageEvent) => {
  if (e.data === 'signedOut') end('signedOut')
})

function end(reason: SignOutReason) {
  current = null
  // Whoever signs in next, here, is this tab's account.
  account = null
  switched = false
  generation++
  over = true
  for (const listener of signedOutListeners) listener(reason)
}

/**
 * Keeps the access token in memory only (never localStorage): a reload
 * forgets it, and the refresh cookie gets a new one.
 */
function keep({ accessToken, expiresIn }: AccessToken) {
  current = { token: accessToken, expiresAt: Date.now() + expiresIn * 1000 - EARLY_MS }
  over = false
}

/** Signed in or up here: this tab is now that account's. */
export function signedIn(access: AccessToken): void {
  keep(access)
  account = accountOf(access.accessToken)
  switched = false
  generation++
}

/** Which sign-in in this tab it is (see `generation`). */
export function sessionGeneration(): number {
  return generation
}

/** The account this tab is for (see `account`); null until it has a token. */
export function sessionAccount(): string | null {
  return account
}

/**
 * A token from the refresh cookie: kept when it's this tab's account, or
 * when none is known yet (a reload, a new tab), which makes it this tab's.
 * Another account's is not kept, and neither is this tab's own: false,
 * and see `switchedAccount()`.
 */
export function refreshed(access: AccessToken): boolean {
  const owner = accountOf(access.accessToken)
  if (account !== null && owner !== account) {
    // The tab's own token goes too, though it may still be good (the
    // refresh came after a 401): nothing more goes out from this tab.
    current = null
    switched = true
    return false
  }
  keep(access)
  account = owner
  return true
}

/** A refresh brought another account's token: no more refreshes until a reload or a sign-in here. */
export function switchedAccount(): boolean {
  return switched
}

/** Whether nobody is signed in, as far as this tab was told (see `over`). */
export function knownSignedOut(): boolean {
  return over
}

/** The access token while it's still good, else null. */
export function accessToken(): string | null {
  return current && current.expiresAt > Date.now() ? current.token : null
}

/**
 * The account a token is for: its `sub` claim, read without checking the
 * signature (the server does that). Null when it can't be read.
 */
function accountOf(token: string): string | null {
  try {
    const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown }
    return typeof claims.sub === 'string' ? claims.sub : null
  } catch {
    return null
  }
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
