import { sha256 } from '@noble/hashes/sha2.js';
import {
  concat,
  encodeFields,
  equalBytes,
  randomBytes,
  utf8,
  uuidBytes,
} from './bytes.js';
import { E2eeError } from './errors.js';

/*
 * A group's id says whose group it is. Everything signed or encrypted in
 * a group names the id, so a server can't pass someone else off as the
 * owner, whose word decides who is in.
 */

const LABEL = utf8('pletyvo/e2ee/v1/group-id');
const RANDOM_BYTES = 8;

/** `random`, with the bits that make a UUID of version 8, and 62 bits of its hash with the owner. */
function idBytes(owner: string, random: Uint8Array): Uint8Array {
  const start = random.slice();
  start[6] = (start[6] & 0x0f) | 0x80;
  const tag = sha256(encodeFields(LABEL, utf8(owner), start)).slice(0, 8);
  tag[0] = (tag[0] & 0x3f) | 0x80;
  return concat(start, tag);
}

/** A new group's id, for the actor URI of who makes it. */
export function makeGroupId(
  owner: string,
  random: Uint8Array = randomBytes(RANDOM_BYTES),
): string {
  if (random.length !== RANDOM_BYTES)
    throw new E2eeError('invalid_input', 'expected 8 random bytes');
  const hex = Array.from(idBytes(owner, random), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

/** Whether `owner` made the group of this id. */
export function isGroupIdOf(groupId: string, owner: string): boolean {
  let bytes: Uint8Array;
  try {
    bytes = uuidBytes(groupId);
  } catch {
    return false;
  }
  return equalBytes(bytes, idBytes(owner, bytes.subarray(0, RANDOM_BYTES)));
}
