import { setPlatform } from '@pletyvo/api-client/platform'
import { setMessagePlatform } from '@pletyvo/core/messages/platform'
import { browser } from '../browser'
import '../i18n'
import { rootStore } from '../lib/e2ee/rootStore'

/*
 * What main.tsx does first, for tests: the app's texts, and what
 * ../platform.ts hands in. Runs before each file of them (vitest.config.ts).
 * What reads files is loaded only once it is used, so that a test can still
 * mock it, and what it is made of.
 */

const files = () => import('../lib/messages/browserFiles')
const videos = () => import('../lib/messages/videoConvert')

setPlatform(browser)
setMessagePlatform({
  roots: rootStore,
  files: {
    seal: async (file) => (await files()).encryptBlob(file),
    preview: async (picture) => (await files()).makePreview(picture),
    readVideo: async (file) => (await videos()).readFacts(file),
    convertVideo: async (...args) => (await videos()).convertVideo(...args),
    keep: (...args) => void import('../lib/messages/attachmentCache').then(({ keepAttachment }) => keepAttachment(...args)),
  },
})
