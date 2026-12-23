import { AsyncLocalStorage } from 'node:async_hooks';
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { integrateFederation } from '@fedify/express';
import {
  type Context,
  createFederation,
  type Federation,
  type RequestContext,
} from '@fedify/fedify';
import { RedisKvStore, RedisMessageQueue } from '@fedify/redis';
import type {
  Request as ExpressRequest,
  RequestHandler,
  Response as ExpressResponse,
} from 'express';
import { Redis } from 'ioredis';
import { z } from 'zod';
import {
  BACKGROUND_JOBS,
  type BackgroundJobsSettings,
  ConsumerFailures,
} from '../common/background-jobs.js';
import type { Env } from '../config/env.schema.js';
import { configureFederationLogging } from './federation-logging.js';
import { FederationQueue } from './federation-queue.js';
import { SOFTWARE } from './software.js';

/** Settings that differ between the running server and the e2e tests. */
export interface FederationSettings {
  /**
   * Fetch from and deliver to private addresses (localhost, 10.0.0.0/8, ...).
   * Off: other servers can't make this one reach into its own network. The
   * e2e tests turn it on for the fake remote server they run on localhost.
   */
  allowPrivateAddress: boolean;
  /**
   * Look people up over plain http when https fails at the network level.
   * For local development only: Fedify's `acct:` WebFinger is https-only,
   * so two local instances on http can't find each other without it.
   */
  httpLookup: boolean;
  /**
   * Take in, and deliver to, servers whose actor or inbox is plain http.
   * Off, as in production: such an actor is refused (toRemoteActor()), and
   * nothing is sent to an inbox that isn't https, so friends-only posts and
   * messages never go out unencrypted. The e2e tests turn it on for their
   * fake remote server.
   */
  allowInsecure: boolean;
}

export const FEDERATION_SETTINGS = Symbol('FEDERATION_SETTINGS');

/**
 * The Express response of the federation request being answered
 * (`middleware()`), for what decides while Fedify answers it
 * (`answerPrivately()`).
 */
const answering = new AsyncLocalStorage<ExpressResponse>();

/**
 * Marks the answer to the federation request being answered as for who
 * asked alone (`Cache-Control: private`), so no shared cache, such as a
 * reverse proxy, keeps it for anyone else: what only a signed request may
 * read, and the 404 the others get. It holds when Fedify answers nothing
 * and Nest does (FederationPagesController).
 */
export function answerPrivately(): void {
  answering.getStore()?.setHeader('Cache-Control', 'private');
}

/**
 * The paths Fedify answers: WebFinger, NodeInfo, actors and their
 * collections and inboxes, posts, the shared inbox. Everything else (the
 * client API, media) goes straight to Nest.
 */
const FEDERATION_PATH =
  /^\/(?:\.well-known\/(?:webfinger|nodeinfo)$|nodeinfo\/|users\/|groups\/|personas\/|posts\/|inbox$)/;

/**
 * What an inbox reads of a POST: activities are a few KiB. Fedify reads the
 * body whole, and Node stops at Content-Length, so a POST must declare one.
 */
const MAX_BODY_BYTES = 1024 * 1024;
const contentLengthSchema = z
  .string()
  .regex(/^\d{1,10}$/)
  .transform(Number)
  .pipe(z.number().max(MAX_BODY_BYTES));

/**
 * Where Fedify's document cache keeps what it read of other servers (for
 * five minutes), each document under its URL: Fedify's default, named here
 * so `forgetDocument()` finds it.
 */
const REMOTE_DOCUMENT_PREFIX = ['_fedify', 'remoteDocument'] as const;

/**
 * The Fedify federation: ActivityPub, WebFinger and NodeInfo at the
 * instance's root (docs/urls.md), with its cache and queue in Redis. Routes
 * are registered by `FederationRoutes`; this owns the plumbing.
 */
@Injectable()
export class FederationService
  implements
    OnModuleInit,
    OnApplicationBootstrap,
    BeforeApplicationShutdown,
    OnApplicationShutdown
{
  private readonly logger = new Logger('Federation');
  readonly federation: Federation<void>;
  private readonly redis: Redis;
  private readonly kv: RedisKvStore;
  private readonly queue: FederationQueue;
  private readonly base: URL;
  /** Whether plain-http inboxes are delivered to (FederationSettings). */
  readonly allowInsecure: boolean;
  private readonly stopping = new AbortController();
  private worker: Promise<void> | undefined;

  constructor(
    config: ConfigService<Env, true>,
    @Inject(FEDERATION_SETTINGS) settings: FederationSettings,
    @Inject(BACKGROUND_JOBS) private readonly jobs: BackgroundJobsSettings,
    private readonly failures: ConsumerFailures,
  ) {
    const url = config.get('REDIS_URL', { infer: true });
    const prefix = config.get('REDIS_PREFIX', { infer: true });
    this.base = new URL(config.get('INSTANCE_URL', { infer: true }));
    this.allowInsecure = settings.allowInsecure;
    // ioredis reconnects by itself; without a listener, each failed attempt
    // would be an unhandled 'error' event.
    const connect = () =>
      new Redis(url).on('error', (error: Error) =>
        this.logger.warn(`Redis: ${error.message}`),
      );
    this.redis = connect();
    this.kv = new RedisKvStore(this.redis, { keyPrefix: `${prefix}fedify::` });
    // A queue worker needs connections of its own: one waits for messages.
    this.queue = new FederationQueue(
      new RedisMessageQueue(connect, {
        queueKey: `${prefix}fedify:queue`,
        lockKey: `${prefix}fedify:lock`,
        channelKey: `${prefix}fedify:channel`,
      }),
    );
    this.federation = createFederation<void>({
      kv: this.kv,
      kvPrefixes: { remoteDocument: [...REMOTE_DOCUMENT_PREFIX] },
      queue: this.queue,
      // Started in onApplicationBootstrap where the background jobs run
      // (elsewhere only enqueued to, for a worker to take), and stopped
      // before Nest closes the database the queue's work needs.
      manuallyStartQueue: true,
      // Addresses are built on INSTANCE_URL, whatever Host a request names.
      origin: this.base.origin,
      allowPrivateAddress: settings.allowPrivateAddress,
      userAgent: { software: `Pletyvo/${SOFTWARE.version}` },
    });
  }

  onModuleInit(): void {
    configureFederationLogging();
  }

  /**
   * Drops what the document cache keeps of `url`, so the next read of it
   * asks its server: for a document that changed there since it was read.
   */
  async forgetDocument(url: URL): Promise<void> {
    await this.kv.delete([...REMOTE_DOCUMENT_PREFIX, url.href]);
  }

  /** A context outside any request, to send activities. */
  context(): Context<void> {
    return this.federation.createContext(this.base, undefined);
  }

  /**
   * A context for a request Nest answers (a path outside the middleware's),
   * to tell who signed it: the request's method, path, query, headers and
   * body as it came (`rawBody`, which the signature's digest covers), at the
   * address INSTANCE_URL gives it, which is what the other server signed
   * whatever proxy passed it on.
   */
  requestContext(
    req: ExpressRequest & { rawBody?: Buffer },
  ): RequestContext<void> {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers))
      for (const each of [value ?? []].flat()) headers.append(name, each);
    const bodyless = req.method === 'GET' || req.method === 'HEAD';
    return this.federation.createContext(
      new Request(new URL(req.originalUrl, this.base), {
        method: req.method,
        headers,
        body: bodyless ? undefined : new Uint8Array(req.rawBody ?? []),
      }),
      undefined,
    );
  }

  /**
   * Express middleware that hands the federation paths to Fedify. Mounted
   * before Nest's own (configureApp), so Fedify reads the request body as it
   * came (signatures cover its digest) and its answers carry none of the
   * client API's headers: no CORS for the web app, no Content-Language. What
   * Fedify doesn't answer (a browser asking for HTML) goes on to Nest.
   */
  middleware(): RequestHandler {
    const handle = integrateFederation(this.federation, () => undefined);
    return (req, res, next) => {
      if (!FEDERATION_PATH.test(req.path)) return next();
      if (req.method === 'POST') {
        const length = req.headers['content-length'];
        if (length === undefined) return void res.status(411).end();
        if (!contentLengthSchema.safeParse(length).success)
          return void res.status(413).end();
      }
      // Public documents: any web page may read them, without cookies.
      const open = req.method === 'GET' || req.method === 'HEAD';
      if (open) res.setHeader('Access-Control-Allow-Origin', '*');
      return answering.run(res, () =>
        handle(req, res, (error?: unknown) => {
          if (open) res.removeHeader('Access-Control-Allow-Origin');
          next(error);
        }),
      );
    };
  }

  /**
   * Takes the queue's tasks (activities to deliver, and received ones to
   * process) where the background jobs run. Where they don't, they are
   * only enqueued, and a worker takes them. Listening ends only on
   * shutdown: any other end (Redis unreachable as it starts) is a failure
   * the process is restarted for (ConsumerFailures).
   */
  onApplicationBootstrap(): void {
    if (!this.jobs.enabled) return;
    const ended = (error?: unknown) => {
      if (!this.stopping.signal.aborted)
        this.failures.stopped('The federation queue', error);
    };
    this.worker = this.federation
      .startQueue(undefined, { signal: this.stopping.signal })
      .then(() => ended(), ended);
  }

  /** No new tasks, and the running ones finish while the database is open. */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping.abort();
    await this.worker;
    await this.queue.drain();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
    await this.redis.quit();
  }
}
