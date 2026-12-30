import { encryptFile, generateFileKey } from '@pletyvo/e2ee'
import { vi } from 'vitest'
import { type DeviceRoot, type MessageFiles, type RootStore, setMessagePlatform } from '../lib/messages/platform'

/*
 * What a device does for encrypted messages, for tests of the shared code:
 * keys are kept in memory, files are encrypted for real, and the rest gives
 * what the test tells it to. Importing it hands it in.
 */

/** A place for keys, empty. */
export function testRoots(): RootStore {
  const roots = new Map<string, DeviceRoot>()
  return {
    read: async (actor) => roots.get(actor) ?? null,
    write: async (root) => void roots.set(root.actor, { ...root }),
    confirm: async (actor, keyVersion, recoveryConfirmed) => {
      const kept = roots.get(actor)
      if (kept?.keyVersion === keyVersion) roots.set(actor, { ...kept, recoveryConfirmed })
    },
    remove: async (actor) => void roots.delete(actor),
    removeOthers: async (actor) => {
      for (const other of [...roots.keys()]) if (other !== actor) roots.delete(other)
    },
    removeAll: async () => roots.clear(),
  }
}

export const messageDevice = {
  roots: testRoots(),
  files: {
    seal: async (file: Blob) => {
      const key = generateFileKey()
      const sealed = await encryptFile(key, new Uint8Array(await file.arrayBuffer()))
      return { key, sealed: new Blob([sealed]) }
    },
    preview: vi.fn<MessageFiles['preview']>(async () => null),
    readVideo: vi.fn<MessageFiles['readVideo']>(async () => null),
    convertVideo: vi.fn<MessageFiles['convertVideo']>(),
    keep: vi.fn<MessageFiles['keep']>(),
  },
}
setMessagePlatform(messageDevice)
