import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
} from 'node:http';
import { z } from 'zod';
import { open, seal } from './address.ts';
import { Apns, type Outcome } from './apns.ts';
import type { Config } from './config.ts';
import { MinuteLimit } from './limits.ts';
import { signedBy } from './vapid.ts';

/** What a push service takes (RFC 8030); Apple leaves less, which `Apns` sees to. */
const MAX_BODY_BYTES = 4096;
/** To one phone, from whichever server. */
const PUSHES_A_MINUTE = 60;

/** `POST /v1/addresses`: the app asks for an address its server can push to. */
const registrationSchema = z.object({
  // Apple's tokens have 32 bytes today; it says not to count on that.
  deviceToken: z.string().regex(/^([0-9a-f]{2}){1,100}$/i),
  // The server's `push.publicKey` (`GET /api/v1/instance`).
  serverKey: z.string().regex(/^B[A-Za-z0-9_-]{86}$/),
  sandbox: z.boolean(),
});

/** `POST /p/<address>`: what a Web Push request says besides its body (RFC 8030). */
const pushSchema = z.object({
  ttl: z.string().regex(/^\d+$/).transform(Number),
  topic: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,32}$/)
    .optional(),
  urgency: z.enum(['very-low', 'low', 'normal', 'high']).optional(),
  // The older encoding keeps half of what decrypting takes in other headers.
  'content-encoding': z.literal('aes128gcm'),
});

/** What a Pletyvo server makes of them: 410 ends the subscription, 503 is tried again. */
const STATUS: Record<Outcome, number> = {
  sent: 201,
  gone: 410,
  too_large: 413,
  later: 503,
};

type Answer = { status: number; headers?: OutgoingHttpHeaders; body?: object };

/** The body of a request; null when it is too large, which isn't read to its end. */
function bodyOf(request: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) return;
      request.pause();
      resolve(null);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    // The sender left: nobody reads the answer.
    request.on('error', () => resolve(null));
  });
}

/** The JSON in `body`; undefined when there is none. */
function json(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString());
  } catch {
    return undefined;
  }
}

/** A failure for the log: its kind and where, not its message, which could name a phone. */
function described(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const { name, stack = '' } = error;
  return name + stack.slice(stack.indexOf('\n    at '));
}

/**
 * The relay: gives phones addresses, and passes what servers push to them on
 * to Apple. It keeps nothing about either, and says neither in `log`.
 */
export function createRelay(
  config: Config,
  {
    log,
    now = Date.now,
    timeout,
  }: {
    log: (line: string) => void;
    now?: () => number;
    /** How long Apple may take to answer, in milliseconds. */
    timeout?: number;
  },
): Server {
  const apns = new Apns(config, log, timeout);
  const limit = new MinuteLimit(PUSHES_A_MINUTE);

  function register(body: Buffer): Answer {
    const { data: phone } = registrationSchema.safeParse(json(body));
    if (!phone) return { status: 400 };
    const endpoint = `${config.PUBLIC_URL}/p/${seal(phone, config.RELAY_KEY)}`;
    return { status: 201, body: { endpoint } };
  }

  async function push(
    address: string,
    headers: IncomingMessage['headers'],
    message: Buffer,
  ): Promise<Answer> {
    const phone = open(address, config.RELAY_KEY);
    if (!phone) return { status: 404 };
    const server = signedBy(headers.authorization, config.PUBLIC_URL, now());
    if (server !== phone.serverKey) return { status: 403 };
    const { data: wanted } = pushSchema.safeParse(headers);
    if (!wanted) return { status: 400 };
    const wait = limit.wait(phone.deviceToken, now());
    if (wait > 0)
      return { status: 429, headers: { 'retry-after': String(wait) } };
    const outcome = await apns.send(
      phone,
      message,
      {
        topic: wanted.topic,
        urgent: wanted.urgency === 'high',
        ttl: wanted.ttl,
      },
      now(),
    );
    return { status: STATUS[outcome] };
  }

  async function answer(request: IncomingMessage): Promise<Answer> {
    const { method, url = '' } = request;
    if (method === 'GET' && url === '/health') return { status: 200 };
    if (method !== 'POST') return { status: 404 };
    const body = await bodyOf(request);
    if (!body) return { status: 413 };
    if (url === '/v1/addresses') return register(body);
    if (url.startsWith('/p/'))
      return push(url.slice('/p/'.length), request.headers, body);
    return { status: 404 };
  }

  const server = createServer((request, response) => {
    void answer(request)
      .catch((error: unknown): Answer => {
        log(`Failed: ${described(error)}`);
        return { status: 500 };
      })
      .then(({ status, headers, body }) => {
        // Not one byte more of a body that is too large. And while the relay
        // stops, no connection is kept for a next request.
        if (!request.complete || !server.listening)
          response.setHeader('connection', 'close');
        if (body) response.setHeader('content-type', 'application/json');
        response
          .writeHead(status, headers)
          .end(body ? JSON.stringify(body) : undefined);
      });
  });
  return server;
}
