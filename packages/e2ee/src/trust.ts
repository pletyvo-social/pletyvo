import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { AccountRecord } from './account.js';
import { type Bytes, encodeFields, equalBytes, u32be, utf8 } from './bytes.js';
import { TRUST_MARK_BYTES } from './constants.js';
import { E2eeError } from './errors.js';

const LABEL = utf8('pletyvo/e2ee/v1/trust-mark');

/** A trust mark the person's server keeps, with the key version it is about. */
export interface TrustMark {
  keyVersion: number;
  mark: Uint8Array;
}

/**
 * What someone's record is to this person's devices:
 * - `trusted`: one of them accepted exactly this record before;
 * - `first_contact`: none ever accepted any record of that person;
 * - `changed`: they accepted another key or version of that person, and
 *   not this one. Warn, and write a mark only once the person accepts.
 */
export type RecordStanding = 'trusted' | 'first_contact' | 'changed';

type Marked = Pick<AccountRecord, 'actor' | 'keyVersion' | 'signingKey'>;

/**
 * This person's mark that they accept `record` as the other person's: an
 * HMAC-SHA-256 under their trust key over the record's actor, key version
 * and signing key. Their server stores it and cannot forge one; any of
 * their devices makes the same mark again and so recognises it.
 */
export function makeTrustMark(trustKey: Uint8Array, record: Marked): Bytes {
  if (trustKey.length !== TRUST_MARK_BYTES)
    throw new E2eeError('invalid_input', 'expected a 32-byte trust key');
  return hmac(
    sha256,
    trustKey,
    encodeFields(
      LABEL,
      utf8(record.actor),
      u32be(record.keyVersion),
      record.signingKey,
    ),
  ) as Bytes;
}

/**
 * Where `record` stands, given every mark the server returned about that
 * person. A mark that is not this person's own for this very record counts
 * for nothing but "they were seen before".
 */
export function classifyRecord(
  trustKey: Uint8Array,
  record: Marked,
  marks: readonly TrustMark[],
): RecordStanding {
  const expected = makeTrustMark(trustKey, record);
  const accepted = marks.some(
    ({ keyVersion, mark }) =>
      keyVersion === record.keyVersion && equalBytes(mark, expected),
  );
  if (accepted) return 'trusted';
  return marks.length === 0 ? 'first_contact' : 'changed';
}
