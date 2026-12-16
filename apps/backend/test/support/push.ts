import {
  createDecipheriv,
  createECDH,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** A throwaway VAPID pair, made for the tests only. */
export const TEST_VAPID = {
  publicKey:
    'BPFUBKQ0H9-ph7CxLe2K0hLna9i9CkJzzvOL1G0tGK_24oDp_3PuFnX3aNo5RgdePLDhb3_e-vc9kSL2FDcFO_8',
  privateKey: 'ZPVAiWnyjKnU90wkuw6QAWiEJP965LmZmP-AZOvFbeA',
  subject: 'mailto:admin@example.org',
};

/** What the fake push service got: the request's headers and its body. */
export interface PushRequest {
  path: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/**
 * A browser's push service on localhost: records what the backend posts,
 * answers `status` (201 unless a test changes it).
 */
export class FakePushService {
  readonly requests: PushRequest[] = [];
  status = 201;
  private server!: Server;
  base = '';

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        this.requests.push({
          path: req.url ?? '',
          headers: req.headers,
          body: Buffer.concat(chunks),
        });
        res.statusCode = this.status;
        res.end();
      });
    });
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = this.server.address() as AddressInfo;
    this.base = `http://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => this.server.close(resolve));
  }

  /** Requests to one browser's endpoint path. */
  to(path: string): PushRequest[] {
    return this.requests.filter((request) => request.path === path);
  }
}

/** A browser's side of a subscription: its keys, and a way to read what comes. */
export class FakeBrowser {
  private readonly ecdh = createECDH('prime256v1');
  readonly auth = randomBytes(16);
  readonly publicKey: Buffer;

  constructor(readonly endpoint: string) {
    this.publicKey = this.ecdh.generateKeys();
  }

  /** The body of `POST /auth/push-subscription`, as `PushSubscription.toJSON()` gives it. */
  subscription() {
    return {
      endpoint: this.endpoint,
      keys: {
        p256dh: this.publicKey.toString('base64url'),
        auth: this.auth.toString('base64url'),
      },
    };
  }

  /** Decrypts an `aes128gcm` message (RFC 8188, keys as RFC 8291 derives them). */
  decrypt(body: Buffer): unknown {
    const salt = body.subarray(0, 16);
    const idLength = body.readUInt8(20);
    const serverKey = body.subarray(21, 21 + idLength);
    const ciphertext = body.subarray(21 + idLength);
    const shared = this.ecdh.computeSecret(serverKey);
    const keyInfo = Buffer.concat([
      Buffer.from('WebPush: info\0'),
      this.publicKey,
      serverKey,
    ]);
    const ikm = Buffer.from(hkdfSync('sha256', shared, this.auth, keyInfo, 32));
    const key = Buffer.from(
      hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16),
    );
    const nonce = Buffer.from(
      hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12),
    );
    const decipher = createDecipheriv('aes-128-gcm', key, nonce);
    decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
    const padded = Buffer.concat([
      decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
      decipher.final(),
    ]);
    // The last record ends with a 2 delimiter, then padding zeros.
    const end = padded.lastIndexOf(2);
    return JSON.parse(padded.subarray(0, end).toString('utf8'));
  }
}
