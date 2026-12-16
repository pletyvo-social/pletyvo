import { sha256 } from '@noble/hashes/sha2.js';
import {
  type Bytes,
  concat,
  encodeFields,
  equalBytes,
  randomBytes,
  utf8,
} from './bytes.js';
import { E2eeError } from './errors.js';

const KEY_BYTES = 32;
const CHECK_BYTES = 3;
/** 35 bytes are exactly 56 characters of 5 bits. */
const TEXT_LENGTH = 56;
/** Crockford's base32: no I, L, O or U. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CHECK_LABEL = utf8('pletyvo/e2ee/v1/recovery-key-check');

/** A new recovery key: 32 random bytes. Nobody chooses one, so nobody guesses one. */
export function generateRecoveryKey(): Bytes {
  return randomBytes(KEY_BYTES);
}

function checkOf(key: Uint8Array): Uint8Array {
  return sha256(encodeFields(CHECK_LABEL, key)).subarray(0, CHECK_BYTES);
}

/**
 * The recovery key as text to write down: the key and 3 check bytes in
 * Crockford base32, 14 groups of 4 joined by `-`.
 */
export function formatRecoveryKey(key: Uint8Array): string {
  if (key.length !== KEY_BYTES)
    throw new E2eeError('invalid_input', 'expected a 32-byte recovery key');
  const bytes = concat(key, checkOf(key));
  let text = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += ALPHABET[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  return text.match(/.{4}/g)!.join('-');
}

/**
 * The recovery key someone typed. Case, spaces and dashes don't matter, and
 * `I` or `L` are read as `1`, `O` as `0`. Throws `recovery_key_invalid` for
 * a typo (the check bytes catch one) or anything that is no recovery key.
 */
export function parseRecoveryKey(text: string): Bytes {
  const invalid = () => new E2eeError('recovery_key_invalid');
  if (typeof text !== 'string') throw invalid();
  const typed = text
    .toUpperCase()
    .replaceAll(/[\s-]/g, '')
    .replaceAll(/[IL]/g, '1')
    .replaceAll('O', '0');
  if (typed.length !== TEXT_LENGTH) throw invalid();
  const bytes = new Uint8Array(KEY_BYTES + CHECK_BYTES);
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const character of typed) {
    const digit = ALPHABET.indexOf(character);
    if (digit < 0) throw invalid();
    value = ((value << 5) | digit) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[at++] = (value >>> bits) & 0xff;
    }
  }
  const key = bytes.slice(0, KEY_BYTES);
  if (!equalBytes(bytes.subarray(KEY_BYTES), checkOf(key))) throw invalid();
  return key;
}
