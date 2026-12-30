import { AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, deleteItemAsync, getItemAsync, setItemAsync } from 'expo-secure-store'

/*
 * What only this app on this phone may read: in the iPhone's keychain, or
 * sealed under a key of Android's Keystore. It is in no backup and on none
 * of the person's other devices. It can be read from the first unlock after
 * the phone started, so also while the screen is locked again: a
 * notification that comes then needs its key.
 */

const HERE = { keychainAccessible: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }

/** All there are, so that all can be forgotten. */
const NAMES = ['signIn', 'messageKeys', 'push'] as const

export type Secret<T> = {
  /** Null when there is none, or none that can be made out. Rejects when the phone won't say. */
  read: () => Promise<T | null>
  /** Null forgets it. */
  write: (value: T | null) => Promise<void>
}

export const secret = <T>(name: (typeof NAMES)[number]): Secret<T> => ({
  read: async () => {
    const text = await getItemAsync(name, HERE)
    try {
      return text === null ? null : (JSON.parse(text) as T)
    } catch {
      return null
    }
  },
  write: (value) => (value === null ? deleteItemAsync(name, HERE) : setItemAsync(name, JSON.stringify(value), HERE)),
})

export async function forgetSecrets(): Promise<void> {
  await Promise.all(NAMES.map((name) => secret(name).write(null)))
}
