import { phone } from '../test/phone'

/** The app started anew. */
function start() {
  jest.resetModules()
  return {
    ...(require('./install') as typeof import('./install')),
    ...(require('./session') as typeof import('./session')),
  }
}

beforeEach(() => phone.reset())

test('clears old secrets at the first start after an install', async () => {
  // An iPhone keeps them when the app is deleted.
  for (const name of ['signIn', 'messageKeys', 'push']) phone.secrets.set(name, '{}')
  await start().clearAfterInstall()
  expect(phone.secrets.size).toBe(0)

  const { signIn } = start()
  await signIn.write({ refreshToken: 'first', attempt: null })
  await start().clearAfterInstall()
  expect(await signIn.read()).not.toBeNull()
})

test('starts, and tries again at the next start, when the phone is locked', async () => {
  phone.secrets.set('signIn', '{}')
  phone.lock(true)
  await start().clearAfterInstall()
  phone.lock(false)
  expect(phone.secrets.size).toBe(1)
  await start().clearAfterInstall()
  expect(phone.secrets.size).toBe(0)
})
