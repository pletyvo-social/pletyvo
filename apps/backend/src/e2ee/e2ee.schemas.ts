import { i18nIssueMessage } from '@nestjs/i18n';
import { z } from 'zod';
import { strictObject } from '../common/strict-object.js';
import {
  E2EE_VERSION,
  ENCRYPTION_KEY_BYTES,
  KEM_CIPHERTEXT_BYTES,
  MAX_ENVELOPE_JSON_BYTES,
  MESSAGE_OVERHEAD_BYTES,
  PADDING_BUCKETS,
  REACTION_CIPHERTEXT_BYTES,
  RECOVERY_BUNDLE_BYTES,
  RECOVERY_SALT_BYTES,
  SIGNATURE_BYTES,
  SIGNING_KEY_BYTES,
  TRUST_MARK_BYTES,
  WRAPPED_KEY_BYTES,
} from './e2ee-sizes.js';

// What devices send for encrypted messages. The server checks shapes and
// sizes only: it never verifies a signature and never decrypts. Bytes are
// base64url without padding, and only the one spelling devices write.

const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** How many base64url characters `bytes` bytes take. */
const charsFor = (bytes: number) => Math.ceil((bytes * 4) / 3);

// The same bytes can be spelled with other last characters (spare bits
// set): refused, so that a value has one form wherever it is compared.
const canonical = (text: string) =>
  Buffer.from(text, 'base64url').toString('base64url') === text;

/** Base64url text of exactly `length` bytes, kept as text. */
export function bytesTextSchema(length: number) {
  const error = i18nIssueMessage('validation.e2ee.bytes', { bytes: length });
  return z
    .string()
    .length(charsFor(length), { error, abort: true })
    .regex(BASE64URL, { error, abort: true })
    .refine(canonical, { error });
}

/** Base64url text of exactly `length` bytes, as a `Buffer`. */
export function bytesSchema(length: number) {
  return bytesTextSchema(length).transform((text) =>
    Buffer.from(text, 'base64url'),
  );
}

/** Base64url text of one of these many bytes: what is padded on the device. */
export function bytesTextOfSchema(
  sizes: readonly number[],
  error = i18nIssueMessage('validation.e2ee.ciphertext'),
) {
  const lengths = sizes.map(charsFor);
  return z
    .string()
    .max(Math.max(...lengths), { error, abort: true })
    .regex(BASE64URL, { error, abort: true })
    .refine((text) => lengths.includes(text.length) && canonical(text), {
      error,
    });
}

export const keyVersionSchema = z
  .int()
  .min(1)
  .max(2147483647)
  .describe('1 at first; one more each time the person starts over.');

/** An actor URI: a person's address between servers. */
export const actorUriSchema = z.url({ protocol: /^https?$/ }).max(2048);

/** A person's public key record, as their device signed it. */
export const accountRecordSchema = strictObject({
  v: z.literal(E2EE_VERSION),
  actor: actorUriSchema.describe('The actor URI of the person it is of.'),
  keyVersion: keyVersionSchema,
  signingKey: bytesSchema(SIGNING_KEY_BYTES).describe(
    `${SIGNING_KEY_BYTES} bytes as base64url: Ed25519, then ML-DSA-65.`,
  ),
  encryptionKey: bytesSchema(ENCRYPTION_KEY_BYTES).describe(
    `${ENCRYPTION_KEY_BYTES} bytes as base64url: ML-KEM-768 with X25519.`,
  ),
  signature: bytesSchema(SIGNATURE_BYTES).describe(
    `${SIGNATURE_BYTES} bytes as base64url: the record signed with its own signing key.`,
  ),
});
export type AccountRecordInput = z.infer<typeof accountRecordSchema>;

/** A time as devices write and sign it: with milliseconds and `Z`. */
export const signedTimeSchema = z.iso
  .datetime()
  .refine((text) => new Date(text).toISOString() === text);

const wrapSchema = strictObject({
  member: actorUriSchema,
  keyVersion: keyVersionSchema,
  kem: bytesTextSchema(KEM_CIPHERTEXT_BYTES),
  wrapped: bytesTextSchema(WRAPPED_KEY_BYTES),
});

/**
 * A chat key wrapped to both people and signed by the one who made it.
 * Kept as the JSON it came as: it is stored and handed on unchanged.
 */
export const envelopeSchema = strictObject({
  v: z.literal(E2EE_VERSION),
  keyId: z.uuid().toLowerCase(),
  creator: actorUriSchema,
  creatorKeyVersion: keyVersionSchema,
  createdAt: signedTimeSchema,
  wraps: z
    .tuple([wrapSchema, wrapSchema])
    // Ordered by member, so the signed bytes have one form.
    .refine(([first, second]) => first.member < second.member),
  signature: bytesTextSchema(SIGNATURE_BYTES),
}).refine(
  (envelope) =>
    Buffer.byteLength(JSON.stringify(envelope)) <= MAX_ENVELOPE_JSON_BYTES,
);
export type EnvelopeInput = z.infer<typeof envelopeSchema>;

/** A message's ciphertext, one of the padded sizes, kept as base64url text. */
export const messageCiphertextTextSchema = bytesTextOfSchema(
  PADDING_BUCKETS.map((bucket) => bucket + MESSAGE_OVERHEAD_BYTES),
);

/** A reaction to a message, encrypted on the device: always 284 bytes, kept as base64url text. */
export const reactionCiphertextTextSchema = bytesTextSchema(
  REACTION_CIPHERTEXT_BYTES,
);

/** A reaction to a message, encrypted on the device, as a `Buffer`. */
export const reactionCiphertextSchema = bytesSchema(REACTION_CIPHERTEXT_BYTES);

/** A message's ciphertext: one of the padded sizes, as a `Buffer`. */
export const messageCiphertextSchema = messageCiphertextTextSchema.transform(
  (text) => Buffer.from(text, 'base64url'),
);

const recoverySchema = {
  salt: bytesSchema(RECOVERY_SALT_BYTES).describe(
    `${RECOVERY_SALT_BYTES} random bytes as base64url.`,
  ),
  bundle: bytesSchema(RECOVERY_BUNDLE_BYTES).describe(
    `${RECOVERY_BUNDLE_BYTES} bytes as base64url: the root secret, sealed under the recovery key.`,
  ),
};

/** `PUT /e2ee/account`. */
export const putAccountSchema = strictObject({
  record: accountRecordSchema,
  recovery: strictObject(recoverySchema),
  replacesKeyVersion: keyVersionSchema
    .nullable()
    .describe(
      '`null` the first time; to start over, the key version these keys replace.',
    ),
});
export type PutAccountInput = z.infer<typeof putAccountSchema>;

/** `PUT /e2ee/account/recovery`. */
export const putRecoverySchema = strictObject({
  keyVersion: keyVersionSchema.describe(
    'The key version whose root secret was sealed again: the current one.',
  ),
  ...recoverySchema,
});
export type PutRecoveryInput = z.infer<typeof putRecoverySchema>;

/** A trust mark about one key version of another person. */
export const trustMarkInputSchema = strictObject({
  keyVersion: keyVersionSchema,
  mark: bytesSchema(TRUST_MARK_BYTES).describe(
    `${TRUST_MARK_BYTES} bytes as base64url.`,
  ),
});
export type TrustMarkInput = z.infer<typeof trustMarkInputSchema>;
