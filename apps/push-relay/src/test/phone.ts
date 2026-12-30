import {
  createDecipheriv,
  createECDH,
  hkdfSync,
  randomBytes,
} from 'node:crypto';

/** A phone with the app: its keys, and a way to read what Apple brings. */
export class TestPhone {
  readonly deviceToken = randomBytes(32).toString('hex');
  readonly #ecdh = createECDH('prime256v1');
  readonly #publicKey = this.#ecdh.generateKeys();
  readonly #auth = randomBytes(16);
  /** What the server gets of them. */
  readonly keys = {
    p256dh: this.#publicKey.toString('base64url'),
    auth: this.#auth.toString('base64url'),
  };

  /** Decrypts a push (`aes128gcm`: RFC 8188, its keys as RFC 8291 derives them). */
  read({ e }: { e: string }): string {
    const body = Buffer.from(e, 'base64');
    const salt = body.subarray(0, 16);
    const idLength = body.readUInt8(20);
    const senderKey = body.subarray(21, 21 + idLength);
    const encrypted = body.subarray(21 + idLength);
    const ikm = hkdfSync(
      'sha256',
      this.#ecdh.computeSecret(senderKey),
      this.#auth,
      Buffer.concat([
        Buffer.from('WebPush: info\0'),
        this.#publicKey,
        senderKey,
      ]),
      32,
    );
    const derive = (info: string, length: number) =>
      Buffer.from(
        hkdfSync('sha256', new Uint8Array(ikm), salt, `${info}\0`, length),
      );
    const decipher = createDecipheriv(
      'aes-128-gcm',
      derive('Content-Encoding: aes128gcm', 16),
      derive('Content-Encoding: nonce', 12),
    );
    decipher.setAuthTag(encrypted.subarray(-16));
    const padded = Buffer.concat([
      decipher.update(encrypted.subarray(0, -16)),
      decipher.final(),
    ]);
    // The text ends with a 2, then zeros.
    return padded.toString('utf8', 0, padded.lastIndexOf(2));
  }
}
