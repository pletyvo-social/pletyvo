import { forgetSecrets } from './secrets'
import { settings } from './settings'

const INSTALLED = 'installed'

/**
 * At the first start after an install, forgets the secrets of the time
 * before. An iPhone keeps them when the app is deleted, so whoever installs
 * it next on that phone would be signed in as the one before.
 */
export async function clearAfterInstall(): Promise<void> {
  if (settings.get(INSTALLED)) return
  try {
    await forgetSecrets()
    settings.set(INSTALLED, 'yes')
  } catch {
    // The phone won't give or take secrets yet: at the next start, then.
  }
}
