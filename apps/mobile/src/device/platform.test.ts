import type { PendingSignupAnswer } from '@pletyvo/types'
import { phone } from '../test/phone'

/** The app started anew. */
function start() {
  jest.resetModules()
  require('./platform')
  return {
    ...(require('@pletyvo/api-client/pendingSignup') as typeof import('@pletyvo/api-client/pendingSignup')),
    ...(require('@pletyvo/api-client/platform') as typeof import('@pletyvo/api-client/platform')),
  }
}

beforeEach(() => phone.reset())
afterEach(() => jest.useRealTimers())

const answer: PendingSignupAnswer = {
  signupId: 'one',
  email: 'olena@example.org',
  codeExpiresAt: '2026-12-30T12:10:00.000Z',
  resendAvailableAt: '2026-12-30T12:01:00.000Z',
  resendInSeconds: 60,
}

test('keeps a sign-up that waits for its code, for an hour', () => {
  jest.useFakeTimers({ now: new Date('2026-12-30T12:00:00Z') })
  const { received, savePendingSignup } = start()
  savePendingSignup(received(answer))
  jest.setSystemTime(new Date('2026-12-30T12:59:00Z'))
  expect(start().loadPendingSignup()).toMatchObject(answer)
  jest.setSystemTime(new Date('2026-12-30T13:01:00Z'))
  expect(start().loadPendingSignup()).toBeNull()
})

test('hands the shared code a phone: one app, no other tabs, a sign-in of its own', async () => {
  const { platform } = start()
  const { hold, server, signIn, tabs } = platform()
  expect(server()).toBe('https://pletyvo.net.ua')
  expect(signIn).not.toBeNull()
  expect(await hold('anything')).toBeInstanceOf(Function)
  const heard = jest.fn()
  tabs('session', heard)('signedOut')
  expect(heard).not.toHaveBeenCalled()
})
