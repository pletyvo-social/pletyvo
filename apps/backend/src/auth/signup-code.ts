import { createHash, randomInt } from 'node:crypto';

/** Six random digits, leading zeros kept: what the person types. */
export function newSignupCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/**
 * What is stored instead of the code. Salted with the sign-up's id, so a
 * hash says nothing about another sign-up's code. A code lives 10 minutes
 * and takes 5 wrong tries, so a fast hash is enough. Redis compares the
 * hashes (`PendingSignups.checkCode()`), in the same step that counts the
 * try.
 */
export function hashSignupCode(signupId: string, code: string): string {
  return createHash('sha256').update(`${signupId}:${code}`).digest('hex');
}
