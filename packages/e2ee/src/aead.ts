import { hkdf as nobleHkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { type Bytes, concat, randomBytes } from './bytes.js';
import { E2eeError } from './errors.js';

export const KEY_BYTES = 32;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;

/** HKDF-SHA-256: `length` bytes from `ikm`, bound to `info`. */
export function hkdf(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length = KEY_BYTES,
): Bytes {
  return nobleHkdf(sha256, ikm, salt, info, length) as Bytes;
}

// WebCrypto wants bytes over a plain ArrayBuffer; a copy only when they aren't.
function plain(bytes: Uint8Array): Bytes {
  return bytes.buffer instanceof ArrayBuffer
    ? (bytes as Bytes)
    : new Uint8Array(bytes);
}

/** An AES-256-GCM key for `aesGcmEncrypt` and `aesGcmDecrypt`. */
export function importAesKey(key: Uint8Array): Promise<CryptoKey> {
  if (key.length !== KEY_BYTES)
    throw new E2eeError('invalid_input', 'expected a 32-byte key');
  return globalThis.crypto.subtle.importKey(
    'raw',
    plain(key),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  );
}

/** AES-256-GCM under a nonce the caller never repeats for this key. */
export async function aesGcmEncrypt(
  key: CryptoKey,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<Bytes> {
  return new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: plain(nonce),
        additionalData: plain(aad),
        tagLength: TAG_BYTES * 8,
      },
      key,
      plain(plaintext),
    ),
  );
}

/** The plaintext; throws `decrypt_failed` when anything was changed. */
export async function aesGcmDecrypt(
  key: CryptoKey,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array,
): Promise<Bytes> {
  try {
    return new Uint8Array(
      await globalThis.crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: plain(nonce),
          additionalData: plain(aad),
          tagLength: TAG_BYTES * 8,
        },
        key,
        plain(ciphertext),
      ),
    );
  } catch {
    throw new E2eeError('decrypt_failed');
  }
}

/**
 * `plaintext` under AES-256-GCM with a random nonce, bound to `aad`: the
 * nonce (12 bytes), then the ciphertext and its tag (16 bytes).
 */
export async function seal(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<Bytes> {
  const nonce = randomBytes(NONCE_BYTES);
  const sealed = await aesGcmEncrypt(
    await importAesKey(key),
    nonce,
    plaintext,
    aad,
  );
  return concat(nonce, sealed);
}

/** What `seal` sealed; throws `decrypt_failed` for anything else. */
export async function open(
  key: Uint8Array,
  sealed: Uint8Array,
  aad: Uint8Array,
): Promise<Bytes> {
  const aesKey = await importAesKey(key);
  if (sealed.length < NONCE_BYTES + TAG_BYTES)
    throw new E2eeError('decrypt_failed');
  return aesGcmDecrypt(
    aesKey,
    sealed.subarray(0, NONCE_BYTES),
    sealed.subarray(NONCE_BYTES),
    aad,
  );
}
