import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DocumentLoader, DocumentLoaderOptions } from '@fedify/fedify';
import { isActor } from '@fedify/vocab';
import { z } from 'zod';
import type { RemoteActorInput } from '../actors/actors.service.js';
import {
  FEDERATION_SETTINGS,
  FederationService,
  type FederationSettings,
} from './federation.service.js';
import { toRemoteActor } from './remote-actor.js';

/** How long a person waits for another server before being told it's silent. */
const LOOKUP_TIMEOUT_MS = 8_000;

/**
 * What another server said about `@name@host`:
 * - `found`: the actor, ready for `ActorsService.upsertRemote`.
 * - `not_found`: the server answers, but has no such actor (or not one
 *   this server can follow).
 * - `unreachable`: the server didn't answer, or isn't a fediverse server.
 */
export type RemoteLookup =
  | { status: 'found'; actor: RemoteActorInput }
  | { status: 'not_found' }
  | { status: 'unreachable' };

/** A fetch the other server answered with "no such thing" (404 or 410). */
export const missingAnswer = z.object({
  response: z.object({ status: z.literal([404, 410]) }),
});

/**
 * What a WebFinger answer must hold for us to follow it: links, of which
 * the `self` one with an ActivityPub type names the actor.
 */
const webFingerAnswer = z.object({
  links: z
    .array(
      z.object({
        rel: z.string(),
        type: z.string().optional(),
        href: z.url().optional(),
      }),
    )
    .optional(),
});

/**
 * Finds a person or group on another server by address: WebFinger, then
 * the actor itself. Fedify refuses private addresses unless the
 * federation allows them (tests), so a typed address can't reach into
 * this server's own network. With `httpLookup` (development only), a
 * server that doesn't answer over https is tried over plain http too.
 */
@Injectable()
export class RemoteActorLookup {
  private readonly logger = new Logger('RemoteActorLookup');

  constructor(
    private readonly federation: FederationService,
    @Inject(FEDERATION_SETTINGS)
    private readonly settings: FederationSettings,
  ) {}

  async lookup(name: string, host: string): Promise<RemoteLookup> {
    // One deadline for the whole lookup. When it passes, the requests made
    // for it are cancelled and the lookup stops waiting, even for a step
    // that doesn't heed the signal.
    const deadline = new AbortController();
    const timer = setTimeout(
      () =>
        deadline.abort(
          new DOMException('Lookup took too long', 'TimeoutError'),
        ),
      LOOKUP_TIMEOUT_MS,
    );
    try {
      return await this.lookupUntil(name, host, deadline.signal);
    } catch (error) {
      // A lookup that broke off (deadline, network) says nothing about the
      // person. Only the kind of failure is logged: its message carries
      // the other server's address.
      this.logger.debug(`Lookup failed: ${errorName(error)}`);
      return { status: 'unreachable' };
    } finally {
      clearTimeout(timer);
    }
  }

  private async lookupUntil(
    name: string,
    host: string,
    signal: AbortSignal,
  ): Promise<RemoteLookup> {
    const started = Date.now();
    const ctx = this.federation.context();
    const documentLoader = withSignal(ctx.documentLoader, signal);
    // Fedify answers null when the actor's document can't be fetched,
    // whatever the reason; these keep the reasons.
    const failures: unknown[] = [];
    const options = {
      signal,
      contextLoader: withSignal(ctx.contextLoader, signal),
      documentLoader: (url: string, loaderOptions?: DocumentLoaderOptions) =>
        documentLoader(url, loaderOptions).catch((error: unknown) => {
          failures.push(error);
          throw error;
        }),
    };
    let object = await until(
      signal,
      ctx.lookupObject(`@${name}@${host}`, options),
    );
    // WebFinger over https found nobody and no document answered: the
    // server may just not speak https (a development one).
    if (!isActor(object) && failures.length === 0 && this.settings.httpLookup) {
      const href = await until(
        signal,
        this.webFingerOverHttp(name, host, signal),
      );
      if (href) object = await until(signal, ctx.lookupObject(href, options));
    }
    if (isActor(object)) {
      const actor = await until(
        signal,
        toRemoteActor(object, documentLoader, this.settings.allowInsecure),
      );
      if (actor) return { status: 'found', actor };
    } else if (failures.length > 0) {
      // WebFinger named the actor, but fetching it failed: only "no such
      // thing" from its server means nobody is there.
      return failures.every((error) => missingAnswer.safeParse(error).success)
        ? { status: 'not_found' }
        : { status: 'unreachable' };
    }
    // No actor: a server that answers NodeInfo is there and said no.
    const nodeInfo = (url: string) =>
      until(
        signal,
        ctx.lookupNodeInfo(url, {
          timeout: LOOKUP_TIMEOUT_MS - (Date.now() - started),
        }),
      ).catch(() => undefined);
    const info =
      (await nodeInfo(`https://${host}/`)) ??
      (this.settings.httpLookup
        ? await nodeInfo(`http://${host}/`)
        : undefined);
    return info ? { status: 'not_found' } : { status: 'unreachable' };
  }

  /**
   * The actor's address from the WebFinger of `@name@host` over plain http,
   * which Fedify never speaks for `acct:`. Null when the server doesn't
   * answer or names no ActivityPub actor. Development only.
   */
  private async webFingerOverHttp(
    name: string,
    host: string,
    signal: AbortSignal,
  ): Promise<string | null> {
    const url = new URL(`http://${host}/.well-known/webfinger`);
    url.searchParams.set('resource', `acct:${name}@${host}`);
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/jrd+json' },
        redirect: 'error',
        signal,
      });
      if (!response.ok) return null;
      const answer = webFingerAnswer.safeParse(await response.json());
      if (!answer.success) return null;
      const self = answer.data.links?.find(
        (link) =>
          link.rel === 'self' &&
          link.href !== undefined &&
          (link.type === 'application/activity+json' ||
            link.type?.startsWith('application/ld+json')),
      );
      return self?.href ?? null;
    } catch {
      // Silent, refused or not JSON: no actor from here.
      return null;
    }
  }
}

/** `loader`, with each of its requests cancelled by `signal`. */
function withSignal(
  loader: DocumentLoader,
  signal: AbortSignal,
): DocumentLoader {
  return (url, options) => loader(url, { ...options, signal });
}

/** `work`, or a rejection as soon as `signal` aborts. */
function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    // Handled even when no longer awaited, so a late failure isn't unhandled.
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) stop();
  });
}

/** The kind of a failure (`FetchError`, `TimeoutError`, ...), not its text. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}
