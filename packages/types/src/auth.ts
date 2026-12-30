/** `ACCOUNT_BLOCKED`: until when an administrator blocked the account, and why. */
export type AccountBlock = { until: string; reason: string }

/** What sign-up, sign-in and refresh answer: the refresh token is in an HttpOnly cookie. */
export type AccessToken = { accessToken: string; expiresIn: number }

/** What the phone app's sign-in routes answer: it has no cookie for the refresh token. */
export type AppTokens = AccessToken & { refreshToken: string }

/**
 * A sign-up waiting for the code emailed to its address, as
 * `POST /auth/register` answers it (202) when the server requires email
 * confirmation, and `POST /auth/register/resend` too. Dates are ISO
 * strings, by the server's clock.
 */
export type PendingSignupAnswer = {
  signupId: string
  email: string
  codeExpiresAt: string
  resendAvailableAt: string
  resendInSeconds: number
}
