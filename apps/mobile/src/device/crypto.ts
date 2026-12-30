import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync, getRandomValues, randomUUID } from 'expo-crypto'

/*
 * `globalThis.crypto`, as far as the packages use it: random bytes, ids, and
 * AES-256-GCM for packages/e2ee/src/aead.ts. All of it is the phone's own.
 * The rest of WebCrypto isn't here, so using it fails at once.
 */

type Gcm = { name: string; iv: Uint8Array; additionalData: Uint8Array; tagLength: number }

const TAG_BYTES = 16

/** What `encrypt` and `decrypt` take: AES-GCM with a whole tag, nothing weaker. */
function check({ name, tagLength }: Gcm) {
  if (name !== 'AES-GCM' || tagLength !== TAG_BYTES * 8) throw new TypeError('Only AES-GCM with a 128-bit tag')
}

/** The bytes alone: a native call may answer with a view of something longer. */
const bufferOf = ({ buffer, byteOffset, byteLength }: Uint8Array) =>
  byteLength === buffer.byteLength ? buffer : buffer.slice(byteOffset, byteOffset + byteLength)

const subtle = {
  importKey: async (format: string, key: Uint8Array, algorithm: string) => {
    if (format !== 'raw' || algorithm !== 'AES-GCM') throw new TypeError('Only raw AES-GCM keys')
    return AESEncryptionKey.import(key)
  },

  encrypt: async (gcm: Gcm, key: AESEncryptionKey, plain: Uint8Array) => {
    check(gcm)
    const sealed = await aesEncryptAsync(plain, key, {
      nonce: { bytes: gcm.iv },
      additionalData: gcm.additionalData,
      tagLength: TAG_BYTES,
    })
    return bufferOf(await sealed.ciphertext({ includeTag: true }))
  },

  decrypt: async (gcm: Gcm, key: AESEncryptionKey, sealed: Uint8Array) => {
    check(gcm)
    const parts = AESSealedData.fromParts(gcm.iv, sealed, TAG_BYTES)
    return bufferOf(await aesDecryptAsync(parts, key, { additionalData: gcm.additionalData }))
  },
}

Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues, randomUUID, subtle }, configurable: true })
