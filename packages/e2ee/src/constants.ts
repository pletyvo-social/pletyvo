// The exact sizes and names of everything this package writes. The backend
// checks what it stores against the same numbers
// (apps/backend/src/e2ee/e2ee-sizes.ts, kept equal by a test).

/** The version every format carries (`v`). */
export const E2EE_VERSION = 1;

/** A signing key: Ed25519 (32 bytes) then ML-DSA-65 (1952). */
export const SIGNING_KEY_BYTES = 1984;
/** An encryption key: ML-KEM-768 with X25519. */
export const ENCRYPTION_KEY_BYTES = 1216;
/** A signature: Ed25519 (64 bytes) then ML-DSA-65 (3309). */
export const SIGNATURE_BYTES = 3373;
/** What `encapsulate` gives for one member of a chat key. */
export const KEM_CIPHERTEXT_BYTES = 1120;
/** A chat key sealed for one member: nonce (12), key (32), tag (16). */
export const WRAPPED_KEY_BYTES = 60;
export const RECOVERY_SALT_BYTES = 16;
/** A root secret sealed with a recovery key: nonce (12), root (32), tag (16). */
export const RECOVERY_BUNDLE_BYTES = 60;
export const TRUST_MARK_BYTES = 32;

/**
 * The sizes a message's payload is padded to before it is sealed, its
 * 4-byte length included: a ciphertext gives away its bucket, not the
 * length of the text.
 */
export const PADDING_BUCKETS = [
  256, 512, 1024, 2048, 4096, 8192, 16384, 32740,
] as const;
/** What sealing adds to a padded payload: nonce (12) and tag (16). */
export const MESSAGE_OVERHEAD_BYTES = 28;
export const MAX_MESSAGE_CIPHERTEXT_BYTES = 32768;
/** A chat key envelope as JSON is about 8 KiB; the server takes up to this. */
export const MAX_ENVELOPE_JSON_BYTES = 16384;

/** How an encrypted file starts: `PLTV` and the format's version. */
export const FILE_MAGIC: Uint8Array = Uint8Array.of(
  0x50,
  0x4c,
  0x54,
  0x56,
  0x01,
);
/** The magic and 7 random bytes. */
export const FILE_HEADER_BYTES = 12;
/** Plain bytes in each chunk of a file but the last. */
export const FILE_CHUNK_BYTES = 65536;
/** 25 MiB, before encryption. */
export const MAX_FILE_BYTES = 26214400;
/** `encryptedFileSize(MAX_FILE_BYTES)`. */
export const MAX_ENCRYPTED_FILE_BYTES = 26220812;
/** Files in one message. */
export const MAX_ATTACHMENTS = 10;
/** Messages someone may send in a chat request that still waits. */
export const REQUEST_MESSAGE_LIMIT = 5;

/** The `mediaType` of a message between two Pletyvo servers. */
export const MESSAGE_MEDIA_TYPE = 'application/vnd.pletyvo.e2ee-message+json';

/** People in a group chat at most, its owner included. */
export const MAX_GROUP_MEMBERS = 100;
