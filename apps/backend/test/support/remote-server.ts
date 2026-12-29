import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportSpki, generateCryptoKeyPair, signRequest } from '@fedify/fedify';

/** An activity a remote inbox received, as JSON. */
export type Received = Record<string, unknown> & { type: string };

/** The key id an HTTP Signature names (draft-cavage or RFC 9421), if any. */
function signerOf(headers: IncomingHttpHeaders): string | null {
  const signature = [headers['signature-input'], headers.signature]
    .flat()
    .join(',');
  return /keyid="([^"]+)"/i.exec(signature)?.[1] ?? null;
}

/**
 * Another ActivityPub server, as small as the tests need: one actor
 * (`/actor`, with its RSA key), a second person beside it (`/neighbour`,
 * with the same key under its own id), and their inboxes (each person's
 * own, and the one they share, `/inbox`), which keep what they receive. It
 * runs on localhost, which only the test app may reach
 * (`allowPrivateAddress`).
 */
/** What a request that isn't a GET is answered (`answer()`): no body, or JSON. */
export interface Answer {
  status: number;
  body?: unknown;
}

/** An answer of `serveWith()` with a status of its own and a JSON body. */
export class Reply {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {}
}

export class RemoteServer {
  readonly received: Received[] = [];
  /**
   * Every activity an inbox received, as `received` has them, with the
   * inbox it came to (a path) and the key id of the request's HTTP
   * Signature (null when unsigned).
   */
  readonly posts: {
    path: string;
    signedBy: string | null;
    activity: Received;
  }[] = [];
  /**
   * Every GET it was asked, answered or not: the path with its query, and
   * the key id of the request's HTTP Signature (null when unsigned).
   */
  readonly gets: { path: string; signedBy: string | null }[] = [];
  /** What GETs of a path answer (`serve()`). */
  private readonly documents = new Map<string, (number | object)[]>();
  /** What GETs of a path answer whatever their query (`serveWith()`, `serveBytes()`). */
  private readonly computed = new Map<
    string,
    (
      url: URL,
      signedBy: string | null,
    ) => number | object | Uint8Array | Promise<number | object | Uint8Array>
  >();
  /** Paths that never answer (`hang()`), until `unhang()`. */
  private readonly hanging = new Set<string>();
  /** Names WebFinger answers besides `remote`, and their actor ids (`webFinger()`). */
  private readonly names = new Map<string, string>();
  /** What a POST, PUT or DELETE of a path answers (`answer()`). */
  readonly answers = new Map<
    string,
    (
      url: URL,
      body: unknown,
      signedBy: string | null,
    ) => Answer | Promise<Answer>
  >();
  /** Every POST, PUT or DELETE that isn't to an inbox: method, path with query, JSON body, signer's key id. */
  readonly sent: {
    method: string;
    path: string;
    body: unknown;
    signedBy: string | null;
  }[] = [];
  /**
   * Fields over the actor's own document (`/actor`), as its server would
   * change them: an avatar (`icon`), a cover (`image`), a bio (`summary`).
   */
  actorFields: Record<string, unknown> = {};
  private server!: Server;
  private keys!: CryptoKeyPair;
  private publicKeyPem!: string;
  origin = '';

  static async start(): Promise<RemoteServer> {
    const remote = new RemoteServer();
    remote.keys = await generateCryptoKeyPair('RSASSA-PKCS1-v1_5');
    remote.publicKeyPem = await exportSpki(remote.keys.publicKey);
    remote.server = createServer((req, res) => {
      if (req.method === 'GET')
        remote.gets.push({ path: req.url!, signedBy: signerOf(req.headers) });
      // Never answered: the asking side's time limits decide.
      if (remote.hanging.has(new URL(req.url!, 'http://x').pathname)) return;
      if (req.method === 'GET' && req.url === '/actor') {
        res.writeHead(200, { 'Content-Type': 'application/activity+json' });
        res.end(
          JSON.stringify({ ...remote.actorDocument(), ...remote.actorFields }),
        );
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
      const resource = asked.searchParams.get('resource') ?? '';
      const named =
        resource === `acct:remote@${host}`
          ? remote.actorId
          : remote.names.get(resource);
      if (
        req.method === 'GET' &&
        asked.pathname === '/.well-known/webfinger' &&
        named
      ) {
        res.writeHead(200, { 'Content-Type': 'application/jrd+json' });
        res.end(
          JSON.stringify({
            subject: resource,
            links: [
              {
                rel: 'self',
                type: 'application/activity+json',
                href: named,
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
      const compute =
        req.method === 'GET' && remote.computed.get(asked.pathname);
      if (compute) {
        void Promise.resolve(compute(asked, signerOf(req.headers))).then(
          (answer) => {
            if (typeof answer === 'number') {
              res.writeHead(answer).end();
            } else if (answer instanceof Reply) {
              res.writeHead(answer.status, {
                'Content-Type': 'application/json',
              });
              res.end(JSON.stringify(answer.body));
            } else if (answer instanceof Uint8Array) {
              res.writeHead(200, {
                'Content-Type': 'application/octet-stream',
              });
              res.end(answer);
            } else {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(answer));
            }
          },
        );
        return;
      }
      const answer =
        req.method !== 'GET' &&
        !asked.pathname.endsWith('/inbox') &&
        remote.answers.get(`${req.method} ${asked.pathname}`);
      if (answer) {
        const signedBy = signerOf(req.headers);
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const body: unknown = text ? JSON.parse(text) : undefined;
          remote.sent.push({
            method: req.method!,
            path: req.url!,
            body,
            signedBy,
          });
          void Promise.resolve(answer(asked, body, signedBy)).then(
            ({ status, body: reply }) => {
              if (reply === undefined) return void res.writeHead(status).end();
              res.writeHead(status, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(reply));
            },
          );
        });
        return;
      }
      if (req.method === 'POST' && asked.pathname.endsWith('/inbox')) {
        const signedBy = signerOf(req.headers);
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const activity = JSON.parse(
            Buffer.concat(chunks).toString('utf8'),
          ) as Received;
          remote.received.push(activity);
          remote.posts.push({ path: asked.pathname, signedBy, activity });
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

  /**
   * GETs of `path`, whatever their query, answer what `answer` makes of
   * the address asked and of who signed the request (the key id, null when
   * unsigned): a status code, or JSON (200); once it resolves, when it is a
   * promise (something done while this server answers).
   */
  serveWith(
    path: string,
    answer: (
      url: URL,
      signedBy: string | null,
    ) => number | object | Promise<number | object>,
  ): void {
    this.computed.set(path, answer);
  }

  /** GETs of `path` answer these bytes, as a file. */
  serveBytes(path: string, bytes: Uint8Array): void {
    this.computed.set(path, () => bytes);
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
   * names it) signed by this actor (or the one whose key `keyId` is), as
   * a server fetches what isn't for everyone (authorized fetch).
   */
  async signGet(
    url: string,
    keyId = this.keyId,
  ): Promise<Record<string, string>> {
    const signed = await signRequest(
      new Request(url, { headers: { Accept: 'application/activity+json' } }),
      this.keys.privateKey,
      new URL(keyId),
      { spec: 'draft-cavage-http-signatures-12' },
    );
    return Object.fromEntries(signed.headers);
  }

  /**
   * A request with a JSON body (or none) to `url` (on the test app, as
   * `INSTANCE_URL` names it), signed by this actor (or the one whose key
   * `keyId` is) as Pletyvo servers sign what they send each other: RFC 9421,
   * the body's digest covered.
   */
  async signSend(
    url: string,
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    body?: object,
    keyId = this.keyId,
  ): Promise<{ headers: Record<string, string>; body: string | undefined }> {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const signed = await signRequest(
      new Request(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: text,
      }),
      this.keys.privateKey,
      new URL(keyId),
      { spec: 'rfc9421' },
    );
    return { headers: Object.fromEntries(signed.headers), body: text };
  }

  /**
   * Answers NodeInfo as a Pletyvo server does, taking members of groups on
   * other servers (`metadata.pletyvo.groupMembers`) unless `groupMembers`
   * is false (or the version of it that is), and answering for its people's profiles
   * (`metadata.pletyvo.profiles`) unless `profiles` is false, and taking
   * part in group chats (`metadata.pletyvo.groupChats`) unless that is.
   */
  speaksPletyvo({
    groupMembers = true,
    profiles = true,
    groupChats = true,
  }: {
    groupMembers?: boolean | number;
    profiles?: boolean;
    groupChats?: boolean;
  } = {}): void {
    this.serveWith('/.well-known/nodeinfo', () => ({
      links: [
        {
          rel: 'http://nodeinfo.diaspora.software/ns/schema/2.1',
          href: `${this.origin}/nodeinfo/2.1`,
        },
      ],
    }));
    this.serveWith('/nodeinfo/2.1', () => ({
      version: '2.1',
      software: { name: 'pletyvo', version: '1.0.0' },
      protocols: ['activitypub'],
      services: { inbound: [], outbound: [] },
      openRegistrations: true,
      usage: { users: {}, localPosts: 0 },
      metadata:
        groupMembers || profiles || groupChats
          ? {
              pletyvo: {
                ...(groupMembers && { groupMembers: Number(groupMembers) }),
                ...(profiles && { profiles: 1 }),
                ...(groupChats && { groupChats: 1 }),
              },
            }
          : {},
    }));
  }

  /** GETs of `path` get no answer at all until `unhang(path)`. */
  hang(path: string): void {
    this.hanging.add(path);
  }

  unhang(path: string): void {
    this.hanging.delete(path);
  }

  /** WebFinger answers `acct:{name}@{this server}` with `actorId`. */
  webFinger(name: string, actorId: string): void {
    this.names.set(`acct:${name}@${new URL(this.origin).host}`, actorId);
  }

  /**
   * POSTs, PUTs or DELETEs of `path` (`method`, any query) answer what
   * `reply` gives for the URL and the JSON body; recorded in `sent`.
   */
  answer(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    reply: (
      url: URL,
      body: unknown,
      signedBy: string | null,
    ) => Answer | Promise<Answer>,
  ): void {
    this.answers.set(`${method} ${path}`, reply);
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

  /** The actor's own inbox: a path of this server. */
  get inboxPath(): string {
    return '/actor/inbox';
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
      inbox: `${id}/inbox`,
      followers,
      endpoints: { sharedInbox: `${this.origin}/inbox` },
      publicKey: { id: keyId, owner: id, publicKeyPem: this.publicKeyPem },
    };
  }
}
