import { setPlatform } from '@pletyvo/api-client/platform'
import { setMessagePlatform } from '@pletyvo/core/messages/platform'
import { browser } from './browser'
import { rootStore } from './lib/e2ee/rootStore'
import { keepAttachment } from './lib/messages/attachmentCache'
import { encryptBlob, makePreview } from './lib/messages/browserFiles'

/*
 * Hands the shared code what it needs of the browser. The first import of
 * main.tsx; tests have test/platform.ts.
 */

setPlatform(browser)

/** Reads and changes videos: a chunk of its own, loaded with the first one. */
const videos = () => import('./lib/messages/videoConvert')

setMessagePlatform({
  roots: rootStore,
  files: {
    seal: encryptBlob,
    preview: makePreview,
    readVideo: async (file) => (await videos()).readFacts(file),
    convertVideo: async (...args) => (await videos()).convertVideo(...args),
    keep: keepAttachment,
  },
})
