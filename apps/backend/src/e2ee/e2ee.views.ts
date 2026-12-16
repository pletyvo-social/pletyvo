import { z } from 'zod';

// Bytes are base64url without padding, as devices send them.

/** A person's public key record. Devices verify its signature; the server doesn't. */
export const accountRecordViewSchema = z
  .object({
    v: z.literal(1),
    actor: z.string().describe('The actor URI of the person it is of.'),
    keyVersion: z.number().int(),
    signingKey: z.string().describe('1984 bytes: Ed25519, then ML-DSA-65.'),
    encryptionKey: z.string().describe('1216 bytes: ML-KEM-768 with X25519.'),
    signature: z
      .string()
      .describe('3373 bytes: the record, signed with `signingKey`.'),
  })
  .meta({ id: 'E2eeAccountRecord' });
export type AccountRecordView = z.infer<typeof accountRecordViewSchema>;

/** `GET /e2ee/account`. */
export const ownAccountViewSchema = z
  .object({
    actor: z
      .string()
      .describe(
        'The user’s own actor URI: what their record names, and must be signed over.',
      ),
    record: accountRecordViewSchema
      .nullable()
      .describe(
        'The current key version; `null` until the user turns encrypted messages on.',
      ),
    recovery: z
      .object({
        salt: z.string().describe('16 bytes.'),
        bundle: z
          .string()
          .describe(
            '60 bytes: the root secret, sealed under the recovery key. Only a device with that key opens it.',
          ),
      })
      .nullable()
      .describe('`null` with `record`.'),
  })
  .meta({ id: 'E2eeOwnAccount' });
export type OwnAccountView = z.infer<typeof ownAccountViewSchema>;

/** The user's mark that they accept one key version of another person. */
export const trustMarkViewSchema = z
  .object({
    keyVersion: z.number().int(),
    mark: z
      .string()
      .describe('32 bytes, made and checked by the user’s devices.'),
  })
  .meta({ id: 'E2eeTrustMark' });
export type TrustMarkView = z.infer<typeof trustMarkViewSchema>;

/** Another person's record, with the user's own marks about them. */
export const keyRecordViewSchema = z
  .object({
    record: accountRecordViewSchema,
    marks: z
      .array(trustMarkViewSchema)
      .describe(
        'Every mark the user has about this person, by key version. None: the user never accepted a key of theirs.',
      ),
  })
  .meta({ id: 'E2eeKeyRecord' });
export type KeyRecordView = z.infer<typeof keyRecordViewSchema>;
