import { Image } from 'expo-image'
import { emptyFiles } from './files'
import { roots } from './roots'
import { secret } from './secrets'

/**
 * Removes what the phone still has of a person once their sign-in is over,
 * however it ended. The shared code forgets their message keys too
 * (e2ee/account.ts), but only once a page has loaded it: a sign-in can end
 * before the first one.
 */
export async function clearTraces(): Promise<void> {
  await Promise.allSettled([
    Promise.resolve().then(emptyFiles),
    Image.clearMemoryCache(),
    Image.clearDiskCache(),
    roots.removeAll(),
    secret('push').write(null),
  ])
}
