import { Inject, Injectable } from '@nestjs/common';
import { getUserAgent, signRequest, validatePublicUrl } from '@fedify/fedify';
import type { Actor } from '../actors/actor.entity.js';
import { FederatedActors } from './federated-actors.service.js';
import {
  FEDERATION_SETTINGS,
  FederationService,
  type FederationSettings,
} from './federation.service.js';
import { SOFTWARE } from './software.js';

/** How long another server has to answer, unless the caller says. */
const TIMEOUT_MS = 5_000;

const USER_AGENT = getUserAgent({ software: `Pletyvo/${SOFTWARE.version}` });

/**
 * A signed request this server did not make, or whose answer it did not
 * read to the end. Its name says which; its message names no address.
 */
export class SignedFetchError extends Error {
  constructor(kind: 'InsecureAddress' | 'NoSigningKey' | 'AnswerTooLarge') {
    super(kind);
    this.name = kind;
  }
}

export interface SignedSendOptions {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Read the body of an answer that isn't a success too (its error, as JSON), within `maxBytes`. */
  errorBodies?: boolean;
  /** Sent as JSON; none when left out. */
  body?: unknown;
  /** The most of a successful answer that is read: more is an error. */
  maxBytes: number;
  /** How long the answer, body included, may take. */
  timeoutMs?: number;
}

export interface SignedGetOptions {
  /** Read the body of an answer that isn't a success too (its error, as JSON), within `maxBytes`. */
  errorBodies?: boolean;
  /** The `Accept` header. */
  accept: string;
  /** The most of a successful answer that is read: more is an error. */
  maxBytes: number;
  /** How long the answer, body included, may take. */
  timeoutMs?: number;
}

/**
 * GETs from another server what it hands only to who asks by name: the
 * request carries an HTTP Signature (RFC 9421) by a local actor's key, as
 * Fedify signs what it fetches for one. For what is no ActivityPub
 * document (a key record, an encrypted file), which Fedify's document
 * loader does not read.
 *
 * It takes that loader's care, since the address is another server's:
 * https only, and no private address, unless the federation settings allow
 * them (development, tests); no redirect followed; within a time limit;
 * and no more read than the caller allows. As with that loader, the name
 * is looked up once to check it and again to connect.
 */
@Injectable()
export class SignedFetch {
  constructor(
    private readonly federation: FederationService,
    private readonly federated: FederatedActors,
    @Inject(FEDERATION_SETTINGS) private readonly settings: FederationSettings,
  ) {}

  /**
   * What `url` answers a GET signed by `as`, an actor of this server: the
   * status, and the body of a success. Whatever keeps it from an answer
   * is thrown.
   */
  get(
    as: Actor,
    url: URL,
    { accept, maxBytes, timeoutMs = TIMEOUT_MS, errorBodies }: SignedGetOptions,
  ): Promise<{ status: number; body: Buffer }> {
    return this.request(
      as,
      url,
      { method: 'GET', accept, errorBodies },
      maxBytes,
      timeoutMs,
    );
  }

  /**
   * What `url` answers a POST, PUT, PATCH or DELETE signed by `as`, an actor of
   * this server, with `body` as JSON (none when left out): the signature
   * covers its digest, so the other server knows it came as sent. The
   * status, and the body of a success; whatever keeps it from an answer is
   * thrown. For the API between Pletyvo servers.
   */
  send(
    as: Actor,
    url: URL,
    {
      method,
      body,
      maxBytes,
      timeoutMs = TIMEOUT_MS,
      errorBodies,
    }: SignedSendOptions,
  ): Promise<{ status: number; body: Buffer }> {
    return this.request(
      as,
      url,
      { method, accept: 'application/json', body, errorBodies },
      maxBytes,
      timeoutMs,
    );
  }

  private async request(
    as: Actor,
    url: URL,
    {
      method,
      accept,
      body,
      errorBodies = false,
    }: {
      method: 'GET' | SignedSendOptions['method'];
      accept: string;
      body?: unknown;
      errorBodies?: boolean;
    },
    maxBytes: number,
    timeoutMs: number,
  ): Promise<{ status: number; body: Buffer }> {
    const plain = url.protocol === 'http:' && this.settings.allowInsecure;
    if (url.protocol !== 'https:' && !plain)
      throw new SignedFetchError('InsecureAddress');
    if (!this.settings.allowPrivateAddress) await validatePublicUrl(url.href);
    // Whether a person other servers can't see may ask is the caller's
    // call: their actor still shows the key that checks what they sign.
    const signer = await this.federated.findById(as.id, { withHidden: true });
    const [key] = signer
      ? await this.federation.context().getActorKeyPairs(signer.identifier)
      : [];
    if (!key) throw new SignedFetchError('NoSigningKey');

    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': USER_AGENT,
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    // A body's digest is signed too (Content-Digest).
    const request = await signRequest(
      new Request(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      key.privateKey,
      key.keyId,
      { spec: 'rfc9421' },
    );
    const response = await fetch(request, {
      redirect: 'manual',
      // Covers the body too: reading it fails once the time is up.
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok && !errorBodies) {
      await response.body?.cancel();
      return { status: response.status, body: Buffer.alloc(0) };
    }
    return { status: response.status, body: await read(response, maxBytes) };
  }
}

/** The body, if it is no larger than `maxBytes`: read no further than that. */
async function read(response: Response, maxBytes: number): Promise<Buffer> {
  const tooLarge = () => new SignedFetchError('AnswerTooLarge');
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the stream.
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
