import {
  createServer,
  type Http2Server,
  type IncomingHttpHeaders,
  type ServerHttp2Session,
  type ServerHttp2Stream,
} from 'node:http2';
import type { AddressInfo } from 'node:net';

/** A push as Apple got it. */
export type ApplePush = {
  headers: IncomingHttpHeaders;
  payload: { aps: unknown; e: string };
  bytes: number;
};

type Answer =
  { status: number; reason?: string; after?: number } | 'none' | 'hang up';

/**
 * Apple's push service on localhost, over HTTP/2 without TLS. Keeps the
 * pushes it gets and answers each with `answer`. As the real one, it takes
 * one push at a time on a new connection, until it has accepted the first.
 */
export class FakeApns {
  readonly pushes: ApplePush[] = [];
  answer: Answer = { status: 200 };
  /** How many connections were opened to it. */
  connections = 0;
  #server!: Http2Server;
  #port = 0;
  readonly #sessions = new Set<ServerHttp2Session>();

  get url(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  /** The pushes to one phone. */
  to(deviceToken: string): ApplePush[] {
    const path = `/3/device/${deviceToken}`;
    return this.pushes.filter(({ headers }) => headers[':path'] === path);
  }

  /** Starts it, after a `stop()` at the address it had. */
  async start(): Promise<void> {
    const server = createServer({ settings: { maxConcurrentStreams: 1 } });
    this.#server = server;
    server.on('session', (session) => {
      this.connections += 1;
      this.#sessions.add(session);
      session.on('error', () => {});
      session.on('close', () => this.#sessions.delete(session));
    });
    const accepted = new WeakSet<object>();
    server.on('stream', (stream: ServerHttp2Stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on('error', () => {});
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        const body = Buffer.concat(chunks);
        this.pushes.push({
          headers,
          payload: JSON.parse(body.toString()) as ApplePush['payload'],
          bytes: body.length,
        });
        const { answer } = this;
        if (answer === 'none') return;
        if (answer === 'hang up') {
          stream.session?.destroy();
          return;
        }
        setTimeout(() => {
          if (stream.destroyed) return;
          const { status, reason } = answer;
          const { session } = stream;
          if (status === 200 && session && !accepted.has(session)) {
            accepted.add(session);
            session.settings({ maxConcurrentStreams: 1000 });
          }
          stream.respond({ ':status': status });
          stream.end(reason && JSON.stringify({ reason }));
        }, answer.after ?? 0);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(this.#port, '127.0.0.1', resolve),
    );
    this.#port = (server.address() as AddressInfo).port;
  }

  /** Says goodbye (GOAWAY) on every connection, as Apple does at times. */
  closeConnections(): void {
    for (const session of this.#sessions) session.close();
  }

  async stop(): Promise<void> {
    for (const session of this.#sessions) session.destroy();
    await new Promise((resolve) => this.#server.close(resolve));
  }
}
