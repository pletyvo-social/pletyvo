import { E2eeError } from './errors.js';

/** Bytes that WebCrypto takes: backed by a plain ArrayBuffer. */
export type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();

export function utf8(text: string): Bytes {
  return encoder.encode(text);
}

export function concat(...parts: Uint8Array[]): Bytes {
  const joined = new Uint8Array(
    parts.reduce((length, part) => length + part.length, 0),
  );
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

/** `n` as 4 bytes, big-endian. */
export function u32be(n: number): Bytes {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff)
    throw new E2eeError('invalid_input', 'expected an unsigned 32-bit number');
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, n);
  return bytes;
}

/** `n` as 8 bytes, big-endian. */
export function u64be(n: number): Bytes {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new E2eeError('invalid_input', 'expected a whole number from 0 up');
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(n));
  return bytes;
}

/**
 * The fields one after another, each behind its length (4 bytes,
 * big-endian). What is signed or bound here is built this way, in a fixed
 * order, so no two lists of fields give the same bytes.
 */
export function encodeFields(...fields: Uint8Array[]): Bytes {
  return concat(...fields.flatMap((field) => [u32be(field.length), field]));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The 16 bytes of a UUID. */
export function uuidBytes(uuid: string): Bytes {
  if (typeof uuid !== 'string' || !UUID.test(uuid))
    throw new E2eeError('invalid_input', 'expected a UUID');
  const digits = uuid.replaceAll('-', '');
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++)
    bytes[i] = Number.parseInt(digits.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** Whether the two are the same bytes, in time that depends on length alone. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

export function randomBytes(length: number): Bytes {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

/** Base64url without padding: how bytes travel in JSON. */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  // In pieces: a spread of the whole array would overflow the stack.
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** The bytes of a base64url string, which must be exactly what `toBase64Url` writes. */
export function fromBase64Url(text: string): Bytes {
  if (
    typeof text !== 'string' ||
    !BASE64URL.test(text) ||
    text.length % 4 === 1
  )
    throw new E2eeError('invalid_input', 'expected base64url');
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  // One way to write each value: spare bits in the last character are refused.
  if (toBase64Url(bytes) !== text)
    throw new E2eeError('invalid_input', 'expected canonical base64url');
  return bytes;
}
