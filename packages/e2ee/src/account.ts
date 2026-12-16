import { ed25519 } from '@noble/curves/ed25519.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { hkdf } from './aead.js';
import {
  type Bytes,
  concat,
  encodeFields,
  fromBase64Url,
  randomBytes,
  toBase64Url,
  u32be,
  utf8,
} from './bytes.js';
import {
  E2EE_VERSION,
  ENCRYPTION_KEY_BYTES,
  SIGNATURE_BYTES,
  SIGNING_KEY_BYTES,
} from './constants.js';
import { E2eeError } from './errors.js';

const ROOT_BYTES = 32;
const ED25519_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
const NO_SALT = new Uint8Array(0);

const ED25519_LABEL = utf8('pletyvo/e2ee/v1/sign/ed25519');
const ML_DSA_LABEL = utf8('pletyvo/e2ee/v1/sign/ml-dsa-65');
const KEM_LABEL = utf8('pletyvo/e2ee/v1/kem');
const TRUST_LABEL = utf8('pletyvo/e2ee/v1/trust');
const RECORD_LABEL = utf8('pletyvo/e2ee/v1/account-record');

/** Everything a person's device derives from their root secret. */
export interface AccountKeys {
  signing: {
    /** Ed25519 (32 bytes) then ML-DSA-65 (1952): what others verify with. */
    publicKey: Uint8Array;
    ed25519Secret: Uint8Array;
    mlDsaSecret: Uint8Array;
  };
  /** ML-KEM-768 with X25519: what chat keys are wrapped to. */
  encryption: { publicKey: Uint8Array; secretKey: Uint8Array };
  /** Makes and checks this person's trust marks. */
  trustKey: Uint8Array;
}

/**
 * What a person publishes: their public keys under one key version, signed
 * with the signing key, so the encryption key is known to belong with it.
 */
export interface AccountRecord {
  v: 1;
  /** The person's actor URI. */
  actor: string;
  /** 1, then one more after each reset. */
  keyVersion: number;
  signingKey: Uint8Array;
  encryptionKey: Uint8Array;
  signature: Uint8Array;
}

/** An account record as JSON: its bytes as base64url. */
export interface AccountRecordJson {
  v: 1;
  actor: string;
  keyVersion: number;
  signingKey: string;
  encryptionKey: string;
  signature: string;
}

/** A new root secret: the 32 random bytes every other key comes from. */
export function generateRootSecret(): Bytes {
  return randomBytes(ROOT_BYTES);
}

/** The person's keys: each from the root by HKDF under a label of its own. */
export function deriveAccountKeys(root: Uint8Array): AccountKeys {
  if (root.length !== ROOT_BYTES)
    throw new E2eeError('invalid_input', 'expected a 32-byte root secret');
  const ed = ed25519.keygen(hkdf(root, NO_SALT, ED25519_LABEL));
  const mlDsa = ml_dsa65.keygen(hkdf(root, NO_SALT, ML_DSA_LABEL));
  const kem = ml_kem768_x25519.keygen(hkdf(root, NO_SALT, KEM_LABEL));
  return {
    signing: {
      publicKey: concat(ed.publicKey, mlDsa.publicKey),
      ed25519Secret: ed.secretKey,
      mlDsaSecret: mlDsa.secretKey,
    },
    encryption: { publicKey: kem.publicKey, secretKey: kem.secretKey },
    trustKey: hkdf(root, NO_SALT, TRUST_LABEL),
  };
}

/** An Ed25519 signature of `message` followed by an ML-DSA-65 one. */
export function hybridSign(keys: AccountKeys, message: Uint8Array): Bytes {
  return concat(
    ed25519.sign(message, keys.signing.ed25519Secret),
    ml_dsa65.sign(message, keys.signing.mlDsaSecret),
  );
}

/**
 * Whether both signatures in `signature` verify under the two halves of
 * `signingKey`: it holds as long as either algorithm does. False, never an
 * exception, for anything malformed.
 */
export function hybridVerify(
  signingKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  if (
    signingKey.length !== SIGNING_KEY_BYTES ||
    signature.length !== SIGNATURE_BYTES
  )
    return false;
  let classical = false;
  let postQuantum = false;
  try {
    classical = ed25519.verify(
      signature.subarray(0, ED25519_SIGNATURE_BYTES),
      message,
      signingKey.subarray(0, ED25519_KEY_BYTES),
      { zip215: false },
    );
  } catch {
    classical = false;
  }
  try {
    postQuantum = ml_dsa65.verify(
      signature.subarray(ED25519_SIGNATURE_BYTES),
      message,
      signingKey.subarray(ED25519_KEY_BYTES),
    );
  } catch {
    postQuantum = false;
  }
  return classical && postQuantum;
}

function isKeyVersion(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 0xffffffff
  );
}

function recordBytes(
  record: Pick<
    AccountRecord,
    'actor' | 'keyVersion' | 'signingKey' | 'encryptionKey'
  >,
): Uint8Array {
  return encodeFields(
    RECORD_LABEL,
    utf8(record.actor),
    u32be(record.keyVersion),
    record.signingKey,
    record.encryptionKey,
  );
}

/** The person's account record for `keyVersion`, signed with their keys. */
export function buildAccountRecord(
  keys: AccountKeys,
  actor: string,
  keyVersion: number,
): AccountRecord {
  if (typeof actor !== 'string' || actor === '')
    throw new E2eeError('invalid_input', 'expected an actor URI');
  if (!isKeyVersion(keyVersion))
    throw new E2eeError('invalid_input', 'expected a key version from 1 up');
  const unsigned = {
    actor,
    keyVersion,
    signingKey: keys.signing.publicKey,
    encryptionKey: keys.encryption.publicKey,
  };
  return {
    v: E2EE_VERSION,
    ...unsigned,
    signature: hybridSign(keys, recordBytes(unsigned)),
  };
}

/**
 * Whether the record is whole and signed by its own signing key. It says
 * nothing of whose key that is: `classifyRecord` does.
 */
export function verifyAccountRecord(record: AccountRecord): boolean {
  if (
    record.v !== E2EE_VERSION ||
    typeof record.actor !== 'string' ||
    record.actor === '' ||
    !isKeyVersion(record.keyVersion) ||
    record.encryptionKey.length !== ENCRYPTION_KEY_BYTES
  )
    return false;
  return hybridVerify(record.signingKey, recordBytes(record), record.signature);
}

export function accountRecordToJson(record: AccountRecord): AccountRecordJson {
  return {
    v: record.v,
    actor: record.actor,
    keyVersion: record.keyVersion,
    signingKey: toBase64Url(record.signingKey),
    encryptionKey: toBase64Url(record.encryptionKey),
    signature: toBase64Url(record.signature),
  };
}

/** Bytes of exactly `length` from a base64url field; null for anything else. */
export function bytesField(value: unknown, length: number): Bytes | null {
  if (typeof value !== 'string') return null;
  try {
    const bytes = fromBase64Url(value);
    return bytes.length === length ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * An account record from JSON a server answered. Throws
 * `unsupported_version` for a newer format and `record_invalid` for a
 * wrong shape or size. The signature is not checked here.
 */
export function accountRecordFromJson(json: unknown): AccountRecord {
  const invalid = () => new E2eeError('record_invalid');
  if (typeof json !== 'object' || json === null) throw invalid();
  const fields = json as Record<string, unknown>;
  if (typeof fields.v === 'number' && fields.v !== E2EE_VERSION)
    throw new E2eeError('unsupported_version');
  const signingKey = bytesField(fields.signingKey, SIGNING_KEY_BYTES);
  const encryptionKey = bytesField(fields.encryptionKey, ENCRYPTION_KEY_BYTES);
  const signature = bytesField(fields.signature, SIGNATURE_BYTES);
  if (
    fields.v !== E2EE_VERSION ||
    typeof fields.actor !== 'string' ||
    fields.actor === '' ||
    !isKeyVersion(fields.keyVersion) ||
    !signingKey ||
    !encryptionKey ||
    !signature
  )
    throw invalid();
  return {
    v: E2EE_VERSION,
    actor: fields.actor,
    keyVersion: fields.keyVersion,
    signingKey,
    encryptionKey,
    signature,
  };
}
