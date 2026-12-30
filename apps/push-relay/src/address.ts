import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** A phone, and the one server that may push to it. */
export type Phone = {
  /** Apple's address of the app on this phone, in hex. */
  deviceToken: string;
  /** The server's public push key (VAPID): a P-256 point, base64url. */
  serverKey: string;
  /** Whether it is a development build of the app: Apple has a host of its own for those. */
  sandbox: boolean;
};

// The relay keeps no list of phones: the address it gives one is the phone
// itself, sealed with the relay's own key. In bytes: the version, a random
// nonce, then encrypted (AES-256-GCM) the flags, the server's key and the
// device token, and the tag.
const VERSION = Buffer.from([1]);
const NONCE_BYTES = 12;
const FLAGS_BYTES = 1;
const SERVER_KEY_BYTES = 65;
const TAG_BYTES = 16;
const SANDBOX = 1;

const CIPHER = 'aes-256-gcm';

/** The address of `phone` at this relay, another one each time. */
export function seal(phone: Phone, key: Buffer): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, key, nonce, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(VERSION);
  return Buffer.concat([
    VERSION,
    nonce,
    cipher.update(Buffer.from([phone.sandbox ? SANDBOX : 0])),
    cipher.update(Buffer.from(phone.serverKey, 'base64url')),
    cipher.update(Buffer.from(phone.deviceToken, 'hex')),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64url');
}

/** The phone behind an address; null for one this relay didn't give. */
export function open(sealed: string, key: Buffer): Phone | null {
  const bytes = Buffer.from(sealed, 'base64url');
  // Buffer passes over what isn't base64url: an address has one spelling.
  if (bytes.toString('base64url') !== sealed) return null;
  const start = VERSION.length + NONCE_BYTES;
  const end = bytes.length - TAG_BYTES;
  if (end - start <= FLAGS_BYTES + SERVER_KEY_BYTES) return null;
  if (!bytes.subarray(0, VERSION.length).equals(VERSION)) return null;

  const decipher = createDecipheriv(
    CIPHER,
    key,
    bytes.subarray(VERSION.length, start),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(VERSION);
  decipher.setAuthTag(bytes.subarray(end));
  try {
    const phone = Buffer.concat([
      decipher.update(bytes.subarray(start, end)),
      decipher.final(),
    ]);
    const token = FLAGS_BYTES + SERVER_KEY_BYTES;
    return {
      deviceToken: phone.toString('hex', token),
      serverKey: phone.toString('base64url', FLAGS_BYTES, token),
      sandbox: phone[0] === SANDBOX,
    };
  } catch {
    // Changed on the way, or sealed with another key.
    return null;
  }
}
