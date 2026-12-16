import type { AccountRecord } from './account.js';
import { hkdf } from './aead.js';
import { encodeFields, utf8 } from './bytes.js';

const LABEL = utf8('pletyvo/e2ee/v1/safety-code');
const GROUPS = 12;
const GROUP_BYTES = 5;

type Party = Pick<AccountRecord, 'actor' | 'signingKey'>;

/**
 * A number two people compare, out loud or side by side, to check that
 * each has the other's real signing key: 12 groups of 5 digits, the same
 * on both sides. If a server swapped a key, the two numbers differ.
 */
export function safetyCode(a: Party, b: Party): string {
  const [first, second] = a.actor <= b.actor ? [a, b] : [b, a];
  const bytes = hkdf(
    encodeFields(
      utf8(first.actor),
      first.signingKey,
      utf8(second.actor),
      second.signingKey,
    ),
    new Uint8Array(0),
    LABEL,
    GROUPS * GROUP_BYTES,
  );
  const groups: string[] = [];
  for (let at = 0; at < bytes.length; at += GROUP_BYTES) {
    let value = 0n;
    for (const byte of bytes.subarray(at, at + GROUP_BYTES))
      value = (value << 8n) | BigInt(byte);
    groups.push((value % 100000n).toString().padStart(5, '0'));
  }
  return groups.join(' ');
}
