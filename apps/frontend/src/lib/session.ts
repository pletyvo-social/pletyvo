/** What sign-up and sign-in answer: the refresh token is in an HttpOnly cookie. */
export type AccessToken = { accessToken: string; expiresIn: number }

let current: { token: string; expiresAt: number } | null = null

/**
 * Keeps the access token in memory only (never localStorage): a reload
 * forgets it, and the refresh cookie gets a new one.
 */
export function signedIn({ accessToken, expiresIn }: AccessToken): void {
  current = { token: accessToken, expiresAt: Date.now() + expiresIn * 1000 }
}

/** The access token, while it's still valid. */
export function accessToken(): string | null {
  return current && current.expiresAt > Date.now() ? current.token : null
}
