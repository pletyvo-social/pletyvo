import type { PendingSignupAnswer } from '@pletyvo/types'
import { platform } from './platform'

/**
 * The answer, plus when a resend opens by this device's clock (epoch ms):
 * counted from the answer's arrival, since the two clocks may differ.
 */
export type PendingSignup = PendingSignupAnswer & { resendAt: number }

export function received(answer: PendingSignupAnswer, now = Date.now()): PendingSignup {
  return { ...answer, resendAt: now + answer.resendInSeconds * 1000 }
}

/** Where the code step is kept, so it survives a reload. Never the password. */
export const PENDING_SIGNUP_KEY = 'pletyvo:pendingSignup'

/** The server forgets a sign-up an hour after it began. */
const SIGNUP_LIFETIME_MS = 60 * 60_000

type Stored = PendingSignup & { startedAt: number }

function isStored(value: unknown): value is Stored {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.signupId === 'string' &&
    typeof v.email === 'string' &&
    typeof v.codeExpiresAt === 'string' &&
    typeof v.resendAvailableAt === 'string' &&
    typeof v.resendInSeconds === 'number' &&
    typeof v.resendAt === 'number' &&
    typeof v.startedAt === 'number'
  )
}

function read(): Stored | null {
  try {
    const value: unknown = JSON.parse(platform().visit.get(PENDING_SIGNUP_KEY) ?? 'null')
    return isStored(value) ? value : null
  } catch {
    return null
  }
}

/** The sign-up of this tab, or null (none, malformed, or its hour is over). */
export function loadPendingSignup(): PendingSignup | null {
  const stored = read()
  if (!stored || Date.now() > stored.startedAt + SIGNUP_LIFETIME_MS) {
    clearPendingSignup()
    return null
  }
  const { startedAt: _, ...pending } = stored
  return pending
}

/** Keeps it; a resend of the same sign-up keeps when it began. */
export function savePendingSignup(pending: PendingSignup): void {
  const previous = read()
  const startedAt = previous?.signupId === pending.signupId ? previous.startedAt : Date.now()
  // Where storage is off (a private window), the step lasts until a reload.
  platform().visit.set(PENDING_SIGNUP_KEY, JSON.stringify({ ...pending, startedAt } satisfies Stored))
}

export function clearPendingSignup(): void {
  platform().visit.remove(PENDING_SIGNUP_KEY)
}

/** What the code typed or pasted holds: its digits, at most 6. */
export function digitsOnly(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6)
}

/**
 * Where an error of the code step shows: `code` under the input, `step` as
 * a message on the step (RESEND_LIMIT too: the last code may still work),
 * `back` on the form (the sign-up is gone: start again), `field` on the
 * form's field that someone took first.
 */
export type SignupErrorAction = { kind: 'code' | 'step' | 'back' } | { kind: 'field'; field: 'email' | 'username' }

export function signupErrorAction(code: string): SignupErrorAction {
  switch (code) {
    case 'CODE_INVALID':
    case 'CODE_EXPIRED':
      return { kind: 'code' }
    case 'SIGNUP_NOT_FOUND':
      return { kind: 'back' }
    case 'EMAIL_TAKEN':
      return { kind: 'field', field: 'email' }
    case 'NAME_TAKEN':
      return { kind: 'field', field: 'username' }
    default:
      return { kind: 'step' }
  }
}
