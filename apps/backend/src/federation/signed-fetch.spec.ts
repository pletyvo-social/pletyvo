import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  exportSpki,
  generateCryptoKeyPair,
  verifyRequest,
} from '@fedify/fedify';
import type { Actor } from '../actors/actor.entity.js';
import type { FederatedActors } from './federated-actors.service.js';
import type {
  FederationService,
  FederationSettings,
} from './federation.service.js';
import { SignedFetch } from './signed-fetch.js';

const actor = { id: 'a1', uri: 'https://here.example/users/alice' } as Actor;
const keyId = `${actor.uri}#main-key`;
const json = { accept: 'application/json', maxBytes: 1000 };

describe('SignedFetch', () => {
  let server: Server;
  let origin: string;
  let keys: CryptoKeyPair;
  /** Every request the other server got. */
  const asked: {
    path: string;
    method: string;
    headers: IncomingHttpHeaders;
    body: string;
  }[] = [];

  beforeAll(async () => {
    keys = await generateCryptoKeyPair('RSASSA-PKCS1-v1_5');
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      asked.push({
        path: req.url!,
        method: req.method!,
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      });
      switch (req.url) {
        case '/made':
          res.writeHead(201, { 'Content-Type': 'application/json' });
          return void res.end('{"made":true}');
        case '/ok':
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return void res.end('hello');
        case '/missing':
          return void res.writeHead(404).end();
        case '/moved':
          return void res.writeHead(302, { Location: '/ok' }).end();
        case '/declared':
          res.writeHead(200, { 'Content-Length': 2000 });
          return void res.end(Buffer.alloc(2000));
        case '/streamed':
          res.writeHead(200);
          res.write(Buffer.alloc(600));
          return void res.end(Buffer.alloc(600));
        default:
        // `/silent`: never answered.
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    asked.length = 0;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  /** As the tests' federation is set, unless `settings` say otherwise. */
  const fetcher = (
    settings: Partial<FederationSettings> = {},
    signer: object | null = { actor, identifier: 'alice', hidden: false },
  ) =>
    new SignedFetch(
      {
        context: () => ({
          getActorKeyPairs: () =>
            Promise.resolve([
              { keyId: new URL(keyId), privateKey: keys.privateKey },
            ]),
        }),
      } as unknown as FederationService,
      { findById: () => Promise.resolve(signer) } as unknown as FederatedActors,
      {
        allowPrivateAddress: true,
        allowInsecure: true,
        httpLookup: false,
        ...settings,
      },
    );
  const at = (path: string) => new URL(path, origin);

  /** Who Fedify says signed what the other server got, the body checked against its digest. */
  const signerOf = async (got: (typeof asked)[number], body = got.body) =>
    verifyRequest(
      new Request(at(got.path), {
        method: got.method,
        headers: got.headers as Record<string, string>,
        body: got.method === 'GET' ? undefined : body,
      }),
      {
        documentLoader: async (url) => ({
          contextUrl: null,
          documentUrl: url,
          document: {
            '@context': [
              'https://www.w3.org/ns/activitystreams',
              'https://w3id.org/security/v1',
            ],
            id: actor.uri,
            type: 'Person',
            inbox: `${actor.uri}/inbox`,
            publicKey: {
              id: keyId,
              owner: actor.uri,
              publicKeyPem: await exportSpki(keys.publicKey),
            },
          },
        }),
      },
    );

  describe('send', () => {
    it('POSTs a JSON body, signed with its digest by the actor`s key', async () => {
      const answer = await fetcher().send(actor, at('/made'), {
        method: 'POST',
        body: { uri: 'https://here.example/posts/1', text: 'Привіт' },
        maxBytes: 1000,
      });
      expect(answer).toEqual({
        status: 201,
        body: Buffer.from('{"made":true}'),
      });
      const [got] = asked;
      expect(got.method).toBe('POST');
      expect(JSON.parse(got.body)).toEqual({
        uri: 'https://here.example/posts/1',
        text: 'Привіт',
      });
      expect(got.headers['content-type']).toBe('application/json');
      expect(got.headers['content-digest']).toMatch(/^sha-256=/);
      expect(got.headers['signature-input']).toContain('"content-digest"');
      expect((await signerOf(got))?.id?.href).toBe(keyId);
    });

    it('signs a body that another server can’t change unseen', async () => {
      await fetcher().send(actor, at('/made'), {
        method: 'POST',
        body: { text: 'yes' },
        maxBytes: 1000,
      });
      expect(await signerOf(asked[0], '{"text":"no"}')).toBeNull();
    });

    it.each(['PUT', 'DELETE'] as const)(
      'sends a %s without a body, still signed',
      async (method) => {
        const answer = await fetcher().send(actor, at('/missing'), {
          method,
          maxBytes: 1000,
        });
        expect(answer.status).toBe(404);
        const [got] = asked;
        expect(got.method).toBe(method);
        expect(got.body).toBe('');
        expect((await signerOf(got))?.id?.href).toBe(keyId);
      },
    );

    it('takes the care a GET does: no plain http, no private address, no redirect', async () => {
      const post = { method: 'POST' as const, body: {}, maxBytes: 1000 };
      await expect(
        fetcher({ allowInsecure: false }).send(actor, at('/made'), post),
      ).rejects.toMatchObject({ name: 'InsecureAddress' });
      await expect(
        fetcher({ allowPrivateAddress: false }).send(actor, at('/made'), post),
      ).rejects.toThrow();
      expect(asked).toEqual([]);
      expect((await fetcher().send(actor, at('/moved'), post)).status).toBe(
        302,
      );
      expect(asked.map((got) => got.path)).toEqual(['/moved']);
    });

    it('gives up on an answer larger than allowed', async () => {
      await expect(
        fetcher().send(actor, at('/declared'), {
          method: 'POST',
          body: {},
          maxBytes: 1000,
        }),
      ).rejects.toMatchObject({ name: 'AnswerTooLarge' });
    });
  });

  it('answers the status and the body of a GET signed by the actor`s key', async () => {
    const answer = await fetcher().get(actor, at('/missing'), json);

    expect(answer).toEqual({ status: 404, body: Buffer.alloc(0) });
    expect(await fetcher().get(actor, at('/ok'), json)).toEqual({
      status: 200,
      body: Buffer.from('hello'),
    });
    const [, { headers }] = asked;
    expect(headers.accept).toBe('application/json');
    expect(headers['user-agent']).toMatch(/^Pletyvo\//);
    // The signature is one Fedify, which checks them here, accepts.
    const signedBy = await verifyRequest(
      new Request(at('/ok'), { headers: headers as Record<string, string> }),
      {
        documentLoader: async (url) => ({
          contextUrl: null,
          documentUrl: url,
          document: {
            '@context': [
              'https://www.w3.org/ns/activitystreams',
              'https://w3id.org/security/v1',
            ],
            id: actor.uri,
            type: 'Person',
            inbox: `${actor.uri}/inbox`,
            publicKey: {
              id: keyId,
              owner: actor.uri,
              publicKeyPem: await exportSpki(keys.publicKey),
            },
          },
        }),
      },
    );
    expect(signedBy?.id?.href).toBe(keyId);
  });

  it('asks nothing over plain http unless the federation allows it', async () => {
    await expect(
      fetcher({ allowInsecure: false }).get(actor, at('/ok'), json),
    ).rejects.toMatchObject({ name: 'InsecureAddress' });
    expect(asked).toEqual([]);
  });

  it('asks nothing of a private address unless the federation allows it', async () => {
    await expect(
      fetcher({ allowPrivateAddress: false }).get(actor, at('/ok'), json),
    ).rejects.toMatchObject({ name: 'UrlError' });
    expect(asked).toEqual([]);
  });

  it('asks nothing for an actor with no key to sign with', async () => {
    await expect(
      fetcher({}, null).get(actor, at('/ok'), json),
    ).rejects.toMatchObject({ name: 'NoSigningKey' });
    expect(asked).toEqual([]);
  });

  it('does not follow a redirect', async () => {
    const answer = await fetcher().get(actor, at('/moved'), json);

    expect(answer.status).toBe(302);
    expect(asked.map((each) => each.path)).toEqual(['/moved']);
  });

  it('gives up on an answer larger than allowed, declared or not', async () => {
    for (const path of ['/declared', '/streamed'])
      await expect(fetcher().get(actor, at(path), json)).rejects.toMatchObject({
        name: 'AnswerTooLarge',
      });
    // Exactly as large as allowed is read.
    const whole = await fetcher().get(actor, at('/streamed'), {
      ...json,
      maxBytes: 1200,
    });
    expect(whole.body).toHaveLength(1200);
  });

  it('gives up on a server that does not answer in time', async () => {
    await expect(
      fetcher().get(actor, at('/silent'), { ...json, timeoutMs: 50 }),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});
