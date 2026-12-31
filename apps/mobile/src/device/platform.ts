import { aloneHere, setPlatform } from '@pletyvo/api-client/platform'
import { setMessagePlatform } from '@pletyvo/core/messages/platform'
import { E2eeError } from '@pletyvo/e2ee'
import { roots } from './roots'
import { signIn } from './session'
import { currentServer, serverSettings, visit } from './settings'
import { upload } from './uploads'
import { visible } from './visible'

/*
 * Hands the shared code what it needs of the phone. index.js imports it
 * before anything that uses it.
 */

setPlatform({
  server: currentServer,
  signIn,
  settings: serverSettings,
  visit,
  alone: aloneHere(),
  // One app has no tabs: nothing to share, and nobody else to hold a name.
  hold: async () => () => undefined,
  tabs: () => () => undefined,
  visible,
  upload,
})

/** Files of private messages come later: until then the app says it can't take one. */
const notYet = () => Promise.reject(new E2eeError('invalid_input', 'No files on the phone yet'))

setMessagePlatform({
  roots,
  files: { seal: notYet, preview: notYet, readVideo: notYet, convertVideo: notYet, keep: () => undefined },
})
