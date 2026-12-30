import { AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY } from 'expo-secure-store'
import { phone } from '../test/phone'
import { forgetSecrets, secret } from './secrets'

test('keeps secrets for this device only', async () => {
  phone.reset()
  const push = secret<{ key: string }>('push')
  await push.write({ key: 'one' })
  expect(await push.read()).toEqual({ key: 'one' })
  await push.write(null)
  await forgetSecrets()
  expect(phone.asked.length).toBeGreaterThan(3)
  for (const options of phone.asked) expect(options).toEqual({ keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY })
})
