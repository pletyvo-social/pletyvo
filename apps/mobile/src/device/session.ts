import type { KeptSignIn, SignInKeeper } from '@pletyvo/api-client/platform'
import { toBase64Url } from '@pletyvo/e2ee'
import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { secret } from './secrets'
import { currentServer } from './settings'

/** The sign-in, with the server it is for: its token goes to no other. */
const kept = secret<KeptSignIn & { server: string }>('signIn')

export const signIn: SignInKeeper = {
  app: `${Platform.OS}/${Constants.expoConfig?.version}`,
  read: async () => {
    const found = await kept.read()
    return found?.server === currentServer() ? { refreshToken: found.refreshToken, attempt: found.attempt } : null
  },
  write: (next) => kept.write(next && { ...next, server: currentServer() }),
  newAttempt: () => toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
}
