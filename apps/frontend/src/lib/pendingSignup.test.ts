import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { device } from '../test/device'
import {
  clearPendingSignup,
  digitsOnly,
  loadPendingSignup,
  PENDING_SIGNUP_KEY,
  received,
  savePendingSignup,
  signupErrorAction,
  type PendingSignup,
} from './pendingSignup'

const NOW = Date.parse('2026-12-18T10:00:00Z')
const pending: PendingSignup = {
  signupId: 'AbCdEfGhIjKlMnOpQrStUv',
  email: 'ada@example.org',
  codeExpiresAt: '2026-12-18T10:10:00.000Z',
  resendAvailableAt: '2026-12-18T10:01:00.000Z',
  resendInSeconds: 60,
  resendAt: NOW + 60_000,
}

describe('pending sign-up', () => {
  beforeEach(() => void vi.useFakeTimers({ now: NOW }))
  afterEach(() => {
    device.reset()
    vi.useRealTimers()
  })

  it('comes back after a reload, without a password', () => {
    savePendingSignup(pending)
    expect(loadPendingSignup()).toEqual(pending)
    expect(device.visit.get(PENDING_SIGNUP_KEY)).not.toMatch(/password/i)
  })

  it('keeps when it began across a resend, and is gone an hour later', () => {
    savePendingSignup(pending)
    vi.setSystemTime(NOW + 50 * 60_000)
    savePendingSignup({ ...pending, resendAvailableAt: '2026-12-18T10:51:00.000Z' })
    vi.setSystemTime(NOW + 60 * 60_000 + 1)
    expect(loadPendingSignup()).toBeNull()
    expect(device.visit.has(PENDING_SIGNUP_KEY)).toBe(false)
  })

  it('is null for nothing or something malformed, which it clears', () => {
    expect(loadPendingSignup()).toBeNull()
    device.visit.set(PENDING_SIGNUP_KEY, '{"signupId":')
    expect(loadPendingSignup()).toBeNull()
    device.visit.set(PENDING_SIGNUP_KEY, JSON.stringify({ signupId: 1 }))
    expect(loadPendingSignup()).toBeNull()
    expect(device.visit.has(PENDING_SIGNUP_KEY)).toBe(false)
  })

  it('is forgotten on clear', () => {
    savePendingSignup(pending)
    clearPendingSignup()
    expect(loadPendingSignup()).toBeNull()
  })
})

describe('received', () => {
  it("counts the resend wait from the answer's arrival, on this device's clock", () => {
    // The server's clock is 5 minutes ahead of this device's.
    const answer = {
      signupId: 'AbCdEfGhIjKlMnOpQrStUv',
      email: 'ada@example.org',
      codeExpiresAt: '2026-12-18T10:15:00.000Z',
      resendAvailableAt: '2026-12-18T10:06:00.000Z',
      resendInSeconds: 60,
    }
    expect(received(answer, NOW)).toEqual({ ...answer, resendAt: NOW + 60_000 })
  })
})

describe('signupErrorAction', () => {
  it('sends a sign-up that is gone back to the form, and a taken name to its field', () => {
    expect(signupErrorAction('SIGNUP_NOT_FOUND')).toEqual({ kind: 'back' })
    expect(signupErrorAction('NAME_TAKEN')).toEqual({ kind: 'field', field: 'username' })
    expect(signupErrorAction('EMAIL_TAKEN')).toEqual({ kind: 'field', field: 'email' })
  })

  it('shows code problems at the input, and the rest on the step', () => {
    expect(signupErrorAction('CODE_INVALID')).toEqual({ kind: 'code' })
    expect(signupErrorAction('CODE_EXPIRED')).toEqual({ kind: 'code' })
    expect(signupErrorAction('EMAIL_LIMIT')).toEqual({ kind: 'step' })
    expect(signupErrorAction('RESEND_TOO_SOON')).toEqual({ kind: 'step' })
    // No more codes, but the last one may still work for minutes.
    expect(signupErrorAction('RESEND_LIMIT')).toEqual({ kind: 'step' })
    expect(signupErrorAction('NETWORK_ERROR')).toEqual({ kind: 'step' })
  })
})

describe('digitsOnly', () => {
  it('keeps only digits, at most 6', () => {
    expect(digitsOnly(' 123 456\n')).toBe('123456')
    expect(digitsOnly('12-34-56-78')).toBe('123456')
    expect(digitsOnly('004213')).toBe('004213')
  })
})
