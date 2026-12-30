import { phone } from '../test/phone'
import { signIn } from './session'
import { chooseServer } from './settings'

beforeEach(() => {
  phone.reset()
  chooseServer('https://example.org')
})

test('gives back what was kept, and forgets it', async () => {
  await signIn.write({ refreshToken: 'first', attempt: 'one' })
  expect(await signIn.read()).toEqual({ refreshToken: 'first', attempt: 'one' })
  await signIn.write(null)
  expect(await signIn.read()).toBeNull()
  expect(phone.secrets.size).toBe(0)
})

test('never gives a token to another server', async () => {
  await signIn.write({ refreshToken: 'first', attempt: null })
  chooseServer('https://other.example')
  expect(await signIn.read()).toBeNull()
  chooseServer('https://example.org')
  expect(await signIn.read()).toEqual({ refreshToken: 'first', attempt: null })
})

test('says which app it is, and makes up a new attempt each time', () => {
  expect(signIn.app).toMatch(/^ios\/\d+\.\d+\.\d+$/)
  const attempts = Array.from({ length: 20 }, () => signIn.newAttempt())
  expect(new Set(attempts).size).toBe(20)
  // What the server takes: 32 bytes in base64url.
  for (const attempt of attempts) expect(attempt).toMatch(/^[\w-]{43}$/)
})

test('says so when the phone can’t read it', async () => {
  phone.lock(true)
  await expect(signIn.read()).rejects.toThrow()
})
