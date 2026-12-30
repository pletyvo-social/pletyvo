import type { DeviceRoot } from '@pletyvo/core/messages/platform'
import { phone } from '../test/phone'
import { roots } from './roots'

const OLENA = 'https://a.example/users/olena'
const TARAS = 'https://a.example/users/taras'
const kept = (actor: string, extra: Partial<DeviceRoot> = {}): DeviceRoot => ({
  actor,
  keyVersion: 1,
  root: Uint8Array.from({ length: 32 }, (_, index) => index * 8),
  recoveryConfirmed: false,
  ...extra,
})

beforeEach(() => phone.reset())

test('gives back what was kept, and null for an account it never kept one for', async () => {
  await roots.write(kept(OLENA))
  expect(await roots.read(OLENA)).toEqual(kept(OLENA))
  expect(await roots.read(TARAS)).toBeNull()
})

test("keeps each account's message keys apart", async () => {
  await Promise.all([roots.write(kept(OLENA)), roots.write(kept(TARAS, { keyVersion: 2 }))])
  expect((await roots.read(OLENA))?.keyVersion).toBe(1)
  expect((await roots.read(TARAS))?.keyVersion).toBe(2)
  await roots.removeOthers(TARAS)
  expect(await roots.read(OLENA)).toBeNull()
  expect(await roots.read(TARAS)).not.toBeNull()
  await roots.remove(TARAS)
  expect(await roots.read(TARAS)).toBeNull()
})

test('leaves nothing on the phone once all are removed', async () => {
  await roots.write(kept(OLENA))
  await roots.removeAll()
  expect(phone.secrets.size).toBe(0)
})

test('notes the confirmed recovery key, for the key version it was made for only', async () => {
  await roots.write(kept(OLENA, { keyVersion: 2 }))
  await roots.confirm(OLENA, 1, true)
  expect((await roots.read(OLENA))?.recoveryConfirmed).toBe(false)
  await roots.confirm(OLENA, 2, true)
  expect((await roots.read(OLENA))?.recoveryConfirmed).toBe(true)
  await roots.confirm(TARAS, 1, true)
  expect(await roots.read(TARAS)).toBeNull()
})

test("answers null for keys it can't read, and leaves them", async () => {
  phone.secrets.set('messageKeys', '{"half of')
  expect(await roots.read(OLENA)).toBeNull()
  await roots.removeOthers(OLENA)
  expect(phone.secrets.get('messageKeys')).toBe('{"half of')
})

test('says so when the phone won’t read them: that is not “none”', async () => {
  await roots.write(kept(OLENA))
  phone.lock(true)
  await expect(roots.read(OLENA)).rejects.toThrow()
  await expect(roots.write(kept(TARAS))).rejects.toThrow()
  phone.lock(false)
  expect(await roots.read(OLENA)).not.toBeNull()
})
