// The sizes of what devices send for encrypted messages. The server runs
// none of the cryptography (`packages/e2ee` is the devices' code): it
// checks shapes and sizes, so that what it stores and passes on is at
// least the right size. `e2ee-sizes.spec.ts` compares each value with the
// package's constant of the same name.

/** The version every record, envelope and payload names (`v`). */
export const E2EE_VERSION = 1;

/** An Ed25519 public key (32) then an ML-DSA-65 one (1952). */
export const SIGNING_KEY_BYTES = 1984;
/** An ML-KEM-768 with X25519 public key. */
export const ENCRYPTION_KEY_BYTES = 1216;
/** An Ed25519 signature (64) then an ML-DSA-65 one (3309). */
export const SIGNATURE_BYTES = 3373;
/** What an encapsulation to an encryption key takes. */
export const KEM_CIPHERTEXT_BYTES = 1120;
/** A chat key (32) under AES-256-GCM: nonce 12, tag 16. */
export const WRAPPED_KEY_BYTES = 60;
export const RECOVERY_SALT_BYTES = 16;
/** A root secret (32) under AES-256-GCM. */
export const RECOVERY_BUNDLE_BYTES = 60;
/** An HMAC-SHA-256. */
export const TRUST_MARK_BYTES = 32;

/** What a message's payload is padded to before it is encrypted. */
export const PADDING_BUCKETS = [
  256, 512, 1024, 2048, 4096, 8192, 16384, 32740,
] as const;
/** A message's ciphertext is a bucket and this much: nonce 12, tag 16. */
export const MESSAGE_OVERHEAD_BYTES = 28;
export const MAX_MESSAGE_CIPHERTEXT_BYTES = 32768;
/** A reaction to a message: its payload padded to 256, nonce 12, tag 16. */
export const REACTION_CIPHERTEXT_BYTES = 284;
/** A chat key envelope as JSON. */
export const MAX_ENVELOPE_JSON_BYTES = 16384;

/** Files in one message. */
export const MAX_ATTACHMENTS = 10;
/** Messages a person may send before their chat request is accepted. */
export const REQUEST_MESSAGE_LIMIT = 5;

/** The `mediaType` of a message sent to another Pletyvo server. */
export const MESSAGE_MEDIA_TYPE = 'application/vnd.pletyvo.e2ee-message+json';

/** The largest encrypted file: 25 MiB and what encrypting it adds. */
export const MAX_ATTACHMENT_BYTES = 26220812;
/** The smallest: an empty file's header (12) and one tag (16). */
export const MIN_ATTACHMENT_BYTES = 28;
/** The first bytes of every encrypted file: `PLTV`, then its version. */
export const FILE_MAGIC_HEX = '504c545601';

/** People in a group chat at most, its owner included. */
export const MAX_GROUP_MEMBERS = 100;
/** A group message is a bucket and this much: its author's signature, nonce, tag. */
export const GROUP_SIGNED_OVERHEAD_BYTES = 3401;
/** A group reaction: a reaction and its author's signature. */
export const GROUP_REACTION_CIPHERTEXT_BYTES = 3657;
/** The sizes a group's sealed name and picture have. */
export const GROUP_PROFILE_BYTES = [
  4124, 8220, 16412, 32796, 49180, 65564, 81948,
] as const;
/** The same as an invited person gets it: sealed to their own key. */
export const GROUP_INVITE_PROFILE_BYTES = [
  5244, 9340, 17532, 33916, 50300, 66684, 83068,
] as const;
