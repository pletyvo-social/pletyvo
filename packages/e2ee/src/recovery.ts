import { hkdf, open, seal } from './aead.js';
import { type Bytes, encodeFields, randomBytes, u32be, utf8 } from './bytes.js';
import { RECOVERY_BUNDLE_BYTES, RECOVERY_SALT_BYTES } from './constants.js';
import { E2eeError } from './errors.js';

const SECRET_BYTES = 32;
const LABEL = utf8('pletyvo/e2ee/v1/recovery');

/** A root secret sealed with a recovery key: what the person's server keeps. */
export interface SealedRoot {
  /** 16 random bytes. */
  salt: Uint8Array;
  /** Nonce, the root under AES-256-GCM, and the tag: 60 bytes. */
  bundle: Uint8Array;
}

// Bound to whose root it is and under which key version: a server cannot
// hand out one person's bundle, or an old one, as another.
function boundTo(actor: string, keyVersion: number): Uint8Array {
  return encodeFields(LABEL, utf8(actor), u32be(keyVersion));
}

/**
 * The root secret sealed under a key made from the recovery key (HKDF with
 * a new salt). Only someone with the recovery key opens it.
 */
export async function sealRoot(
  root: Uint8Array,
  recoveryKey: Uint8Array,
  actor: string,
  keyVersion: number,
): Promise<SealedRoot> {
  if (root.length !== SECRET_BYTES || recoveryKey.length !== SECRET_BYTES)
    throw new E2eeError(
      'invalid_input',
      'expected a 32-byte root secret and recovery key',
    );
  const salt = randomBytes(RECOVERY_SALT_BYTES);
  const bundle = await seal(
    hkdf(recoveryKey, salt, LABEL),
    root,
    boundTo(actor, keyVersion),
  );
  return { salt, bundle };
}

/**
 * The root secret back from what the server keeps. Throws
 * `recovery_key_wrong` when the recovery key is another one, or the bundle
 * is not this person's of this key version.
 */
export async function openRoot(
  sealed: SealedRoot,
  recoveryKey: Uint8Array,
  actor: string,
  keyVersion: number,
): Promise<Bytes> {
  const wrong = () => new E2eeError('recovery_key_wrong');
  if (
    recoveryKey.length !== SECRET_BYTES ||
    sealed.salt.length !== RECOVERY_SALT_BYTES ||
    sealed.bundle.length !== RECOVERY_BUNDLE_BYTES
  )
    throw wrong();
  try {
    return await open(
      hkdf(recoveryKey, sealed.salt, LABEL),
      sealed.bundle,
      boundTo(actor, keyVersion),
    );
  } catch {
    throw wrong();
  }
}
