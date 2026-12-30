import { sign } from 'node:crypto';
import {
  type ClientHttp2Session,
  connect,
  type OutgoingHttpHeaders,
} from 'node:http2';
import { z } from 'zod';
import type { Phone } from './address.ts';
import type { Config } from './config.ts';

/**
 * What became of a push: Apple took it, the phone has the app no more, it
 * is too large, or it may be sent again later.
 */
export type Outcome = 'sent' | 'gone' | 'too_large' | 'later';

/** How the server wants a push delivered. */
export type Delivery = {
  /** A newer push with the same one replaces an older one on the phone. */
  topic?: string;
  urgent: boolean;
  /** Seconds it may wait for a phone that is off; 0: now or never. */
  ttl: number;
};

/** Apple refuses a larger payload. */
const MAX_PAYLOAD_BYTES = 4096;
/** Apple keeps no push longer. */
const MAX_TTL = 30 * 24 * 60 * 60;
/** Apple takes a key token for an hour, and a new one every 20 minutes. */
const TOKEN_MS = 50 * 60_000;
/** Less than the 10 s after which a Pletyvo server gives up on an answer. */
const TIMEOUT_MS = 8000;

/** With these Apple says that the address isn't one of the app on a phone (any more). */
const GONE = new Set(['BadDeviceToken', 'DeviceTokenNotForTopic']);

const refusalSchema = z.object({ reason: z.string().regex(/^\w{1,64}$/) });

/** Apple's host for a phone; `instead`, if any (tests). */
export function appleUrl(sandbox: boolean, instead?: string): string {
  return (
    instead ??
    (sandbox
      ? 'https://api.sandbox.push.apple.com'
      : 'https://api.push.apple.com')
  );
}

/**
 * What Apple gets of a push: the server's encrypted message as it came, and
 * the names of a general line in the phone's language ("A new notification").
 * The app's extension puts the decrypted message in its place
 * (`mutable-content`); the general line shows when it can't.
 */
function payloadOf(message: Buffer): string {
  return JSON.stringify({
    aps: {
      alert: { 'title-loc-key': 'push.title', 'loc-key': 'push.general' },
      'mutable-content': 1,
      sound: 'default',
    },
    e: message.toString('base64'),
  });
}

/** Apple's push service (APNs), over one HTTP/2 connection per host. */
export class Apns {
  readonly #config: Config;
  readonly #log: (line: string) => void;
  readonly #timeout: number;
  readonly #sessions = new Map<string, ClientHttp2Session>();
  #token = { text: '', madeAt: 0 };

  constructor(
    config: Config,
    log: (line: string) => void,
    timeout = TIMEOUT_MS,
  ) {
    this.#config = config;
    this.#log = log;
    this.#timeout = timeout;
  }

  async send(
    { deviceToken, sandbox }: Phone,
    message: Buffer,
    { topic, urgent, ttl }: Delivery,
    now: number,
  ): Promise<Outcome> {
    const payload = payloadOf(message);
    if (payload.length > MAX_PAYLOAD_BYTES) return 'too_large';
    const expires = Math.floor(now / 1000) + Math.min(ttl, MAX_TTL);
    const { status, reason } = await this.#post(
      appleUrl(sandbox, this.#config.APNS_URL),
      {
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        authorization: `bearer ${this.#keyToken(now)}`,
        'apns-topic': this.#config.APNS_TOPIC,
        'apns-push-type': 'alert',
        'apns-priority': urgent ? 10 : 5,
        'apns-expiration': ttl === 0 ? 0 : expires,
        ...(topic && { 'apns-collapse-id': topic }),
      },
      payload,
    );
    if (status === 200) return 'sent';
    if (status === 410) return 'gone';
    this.#log(
      status
        ? `Apple refused a push: ${status} ${reason ?? '(no reason)'}`
        : 'Apple gave no answer to a push',
    );
    if (reason && GONE.has(reason)) return 'gone';
    if (status === 413) return 'too_large';
    // Apple has trouble, or this relay is set up wrong (its key, its topic):
    // neither may cost a phone its subscription.
    return 'later';
  }

  /** The token that proves the relay's key to Apple (a JWT), made anew when the last one is old. */
  #keyToken(now: number): string {
    const age = now - this.#token.madeAt;
    // Below zero when the clock was set back.
    if (age < 0 || age >= TOKEN_MS) {
      const encode = (part: object) =>
        Buffer.from(JSON.stringify(part)).toString('base64url');
      const header = { alg: 'ES256', kid: this.#config.APNS_KEY_ID };
      const claims = {
        iss: this.#config.APNS_TEAM_ID,
        iat: Math.floor(now / 1000),
      };
      const content = `${encode(header)}.${encode(claims)}`;
      const signature = sign('sha256', Buffer.from(content), {
        key: this.#config.APNS_KEY,
        dsaEncoding: 'ieee-p1363',
      });
      this.#token = {
        text: `${content}.${signature.toString('base64url')}`,
        madeAt: now,
      };
    }
    return this.#token.text;
  }

  /** The open connection to `url`, or a new one. */
  #session(url: string): ClientHttp2Session {
    const open = this.#sessions.get(url);
    if (open && !open.closed && !open.destroyed) return open;
    // On a new connection Apple takes one push, and says how many more at
    // once when it has seen a good key token: the others wait till then.
    const session = connect(url, { peerMaxConcurrentStreams: 1 });
    session.on('error', (error: NodeJS.ErrnoException) =>
      this.#log(`The connection to Apple failed: ${error.code ?? error.name}`),
    );
    this.#sessions.set(url, session);
    return session;
  }

  /** Apple's answer to one request; without a status when none came. */
  #post(
    url: string,
    headers: OutgoingHttpHeaders,
    payload: string,
  ): Promise<{ status?: number; reason?: string }> {
    return new Promise((resolve) => {
      const session = this.#session(url);
      const request = session.request(headers, {
        signal: AbortSignal.timeout(this.#timeout),
      });
      let status: number | undefined;
      let body = '';
      request.setEncoding('utf8');
      request.on('response', (answer) => (status = answer[':status']));
      request.on('data', (chunk: string) => (body += chunk));
      // Whatever went wrong, 'close' comes next.
      request.on('error', () => {});
      request.on('close', () => {
        // The connection may be dead without a word: the next push opens
        // another, and this one ends with the pushes still on it.
        if (!status) session.close();
        resolve({ status, reason: reasonIn(body) });
      });
      request.end(payload);
    });
  }
}

/** Why Apple refused, from its answer; it goes into the log, so only a plain word. */
function reasonIn(body: string): string | undefined {
  try {
    return refusalSchema.safeParse(JSON.parse(body)).data?.reason;
  } catch {
    return undefined;
  }
}
