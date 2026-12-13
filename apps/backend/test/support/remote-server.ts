import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportSpki, generateCryptoKeyPair, signRequest } from '@fedify/fedify';

/** An activity a remote inbox received, as JSON. */
export type Received = Record<string, unknown> & { type: string };

/**
 * Another ActivityPub server, as small as the tests need: one actor
 * (`/actor`, with its RSA key) and its inbox, which keeps what it receives.
 * It runs on localhost, which only the test app may reach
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
   * `privateKey` (this actor's unless given). Send it with `send()`.
   */
  async sign(
    url: string,
    activity: object,
    privateKey: CryptoKey = this.keys.privateKey,
  ): Promise<{ headers: Record<string, string>; body: string }> {
    const body = JSON.stringify(activity);
    const signed = await signRequest(
      new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/activity+json' },
        body,
      }),
      privateKey,
      new URL(this.keyId),
      { spec: 'draft-cavage-http-signatures-12' },
    );
    return { headers: Object.fromEntries(signed.headers), body };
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

  private actorDocument() {
    return {
      '@context': [
        'https://www.w3.org/ns/activitystreams',
        'https://w3id.org/security/v1',
      ],
      id: this.actorId,
      type: 'Person',
      preferredUsername: 'remote',
      name: 'Remote Person',
      inbox: `${this.origin}/inbox`,
      endpoints: { sharedInbox: `${this.origin}/inbox` },
      publicKey: {
        id: this.keyId,
        owner: this.actorId,
        publicKeyPem: this.publicKeyPem,
      },
    };
  }
}
