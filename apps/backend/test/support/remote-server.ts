import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportSpki, generateCryptoKeyPair, signRequest } from '@fedify/fedify';

/** An activity a remote inbox received, as JSON. */
export type Received = Record<string, unknown> & { type: string };

/**
 * Another ActivityPub server, as small as the tests need: one actor
 * (`/actor`, with its RSA key), a second person beside it (`/neighbour`,
 * with the same key under its own id), and their inbox, which keeps what
 * it receives. It runs on localhost, which only the test app may reach
 * (`allowPrivateAddress`).
 */
export class RemoteServer {
  readonly received: Received[] = [];
  /** What GETs of a path answer (`serve()`). */
  private readonly documents = new Map<string, (number | object)[]>();
  private server!: Server;
  private keys!: CryptoKeyPair;
  private publicKeyPem!: string;
  origin = '';

  static async start(): Promise<RemoteServer> {
    const remote = new RemoteServer();
    remote.keys = await generateCryptoKeyPair('RSASSA-PKCS1-v1_5');
    remote.publicKeyPem = await exportSpki(remote.keys.publicKey);
    remote.server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/actor') {
        res.writeHead(200, { 'Content-Type': 'application/activity+json' });
        res.end(JSON.stringify(remote.actorDocument()));
        return;
      }
      if (req.method === 'GET' && req.url === '/neighbour') {
        res.writeHead(200, { 'Content-Type': 'application/activity+json' });
        res.end(JSON.stringify(remote.actorDocument('neighbour')));
        return;
      }
      // WebFinger by address, which the app asks over plain http for a
      // host that isn't https (`FEDERATION_ALLOW_INSECURE`).
      const host = new URL(remote.origin).host;
      const asked = new URL(req.url!, remote.origin);
      if (
        req.method === 'GET' &&
        asked.pathname === '/.well-known/webfinger' &&
        asked.searchParams.get('resource') === `acct:remote@${host}`
      ) {
        res.writeHead(200, { 'Content-Type': 'application/jrd+json' });
        res.end(
          JSON.stringify({
            subject: `acct:remote@${host}`,
            links: [
              {
                rel: 'self',
                type: 'application/activity+json',
                href: remote.actorId,
              },
            ],
          }),
        );
        return;
      }
      const answers = req.method === 'GET' && remote.documents.get(req.url!);
      if (answers) {
        const answer = answers.length > 1 ? answers.shift()! : answers[0];
        if (typeof answer === 'number') {
          res.writeHead(answer).end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/activity+json' });
        res.end(JSON.stringify(answer));
        return;
      }
      if (req.method === 'POST' && req.url === '/inbox') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          remote.received.push(
            JSON.parse(Buffer.concat(chunks).toString('utf8')) as Received,
          );
          res.writeHead(202).end();
        });
        return;
      }
      res.writeHead(404).end();
    });
    remote.server.listen(0, '127.0.0.1');
    await once(remote.server, 'listening');
    const { port } = remote.server.address() as AddressInfo;
    remote.origin = `http://127.0.0.1:${port}`;
    return remote;
  }

  get actorId(): string {
    return `${this.origin}/actor`;
  }

  get keyId(): string {
    return `${this.actorId}#main-key`;
  }

  /** The actor's followers collection, as its posts for followers name it. */
  get followersId(): string {
    return `${this.origin}/followers`;
  }

  /** Another person on this server, who signs with `neighbourKeyId`. */
  get neighbourId(): string {
    return `${this.origin}/neighbour`;
  }

  get neighbourKeyId(): string {
    return `${this.neighbourId}#main-key`;
  }

  /**
   * GETs of `path` answer `answers` in turn, the last one from then on: a
   * status code, or a document (200).
   */
  serve(path: string, ...answers: (number | object)[]): void {
    this.documents.set(path, answers);
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  /**
   * `activity` POSTed to `url` (on the test app, as `INSTANCE_URL` names
   * it), with a draft-cavage HTTP Signature as Mastodon makes them, by
   * `privateKey` (this actor's unless given), under `keyId` (this actor's
   * unless given). Send it with `send()`.
   */
  async sign(
    url: string,
    activity: object,
    privateKey: CryptoKey = this.keys.privateKey,
    keyId = this.keyId,
  ): Promise<{ headers: Record<string, string>; body: string }> {
    const body = JSON.stringify(activity);
    const signed = await signRequest(
      new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/activity+json' },
        body,
      }),
      privateKey,
      new URL(keyId),
      { spec: 'draft-cavage-http-signatures-12' },
    );
    return { headers: Object.fromEntries(signed.headers), body };
  }

  /**
   * The headers of a GET of `url` (on the test app, as `INSTANCE_URL`
   * names it) signed by this actor, as a server fetches what isn't for
   * everyone (authorized fetch).
   */
  async signGet(url: string): Promise<Record<string, string>> {
    const signed = await signRequest(
      new Request(url, { headers: { Accept: 'application/activity+json' } }),
      this.keys.privateKey,
      new URL(this.keyId),
      { spec: 'draft-cavage-http-signatures-12' },
    );
    return Object.fromEntries(signed.headers);
  }

  /** Waits until the inbox has received an activity `match` accepts. */
  async waitFor(
    match: (activity: Received) => boolean,
    timeoutMs = 10_000,
  ): Promise<Received> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.received.find(match);
      if (found) return found;
      if (Date.now() > deadline)
        throw new Error('The remote inbox received no such activity');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /**
   * A person at `path` on this server, with the same key and inbox as its
   * actor, and `changes` over the document (a name left out is `undefined`).
   * Serve it with `serve()`; sign as it with `sign()`, under `${id}#main-key`.
   */
  personAt(path: string, changes: Record<string, unknown> = {}) {
    const id = `${this.origin}${path}`;
    return {
      ...this.actorDocument(),
      id,
      followers: `${id}/followers`,
      publicKey: {
        id: `${id}#main-key`,
        owner: id,
        publicKeyPem: this.publicKeyPem,
      },
      ...changes,
    };
  }

  private actorDocument(name: 'remote' | 'neighbour' = 'remote') {
    const [id, keyId, followers] =
      name === 'remote'
        ? [this.actorId, this.keyId, this.followersId]
        : [
            this.neighbourId,
            this.neighbourKeyId,
            `${this.neighbourId}/followers`,
          ];
    return {
      '@context': [
        'https://www.w3.org/ns/activitystreams',
        'https://w3id.org/security/v1',
      ],
      id,
      type: 'Person',
      preferredUsername: name,
      name: name === 'remote' ? 'Remote Person' : 'Neighbour Person',
      inbox: `${this.origin}/inbox`,
      followers,
      endpoints: { sharedInbox: `${this.origin}/inbox` },
      publicKey: { id: keyId, owner: id, publicKeyPem: this.publicKeyPem },
    };
  }
}
