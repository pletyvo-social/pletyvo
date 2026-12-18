/** How long a sign-up code works after it is sent. */
export const CODE_TTL_MS = 10 * 60_000;
/** How long a pending sign-up waits for its code, from when it began. */
export const SIGNUP_TTL_MS = 60 * 60_000;
/** Wrong codes one code takes before it stops working. */
export const MAX_WRONG_TRIES = 5;
/** The wait between two codes for one sign-up. */
export const RESEND_COOLDOWN_MS = 60_000;
/** Codes one sign-up may send, the first included. */
export const MAX_SENDS = 5;
/** Code emails one address may get, across sign-ups, in a window. */
export const EMAIL_DAILY_LIMIT = 10;
/** That window, in seconds, counted from the first email in it. */
export const EMAIL_LIMIT_WINDOW_S = 24 * 3600;
