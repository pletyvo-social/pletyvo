import { Injectable, Logger } from '@nestjs/common';
import type { DocumentLoader } from '@fedify/fedify';
import { isActor } from '@fedify/vocab';
import { z } from 'zod';
import type { RemoteActorInput } from '../actors/actors.service.js';
import { FederationService } from './federation.service.js';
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
const missingAnswer = z.object({
  response: z.object({ status: z.literal([404, 410]) }),
});

/**
 * Finds a person or group on another server by address: WebFinger, then
 * the actor itself. Fedify refuses private addresses unless the
 * federation allows them (tests), so a typed address can't reach into
 * this server's own network.
 */
@Injectable()
export class RemoteActorLookup {
  private readonly logger = new Logger('RemoteActorLookup');

  constructor(private readonly federation: FederationService) {}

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
    const object = await until(
      signal,
      ctx.lookupObject(`@${name}@${host}`, {
        signal,
        contextLoader: withSignal(ctx.contextLoader, signal),
        documentLoader: (url, options) =>
          documentLoader(url, options).catch((error: unknown) => {
            failures.push(error);
            throw error;
          }),
      }),
    );
    if (isActor(object)) {
      const actor = await until(signal, toRemoteActor(object, documentLoader));
      if (actor) return { status: 'found', actor };
    } else if (failures.length > 0) {
      // WebFinger named the actor, but fetching it failed: only "no such
      // thing" from its server means nobody is there.
      return failures.every((error) => missingAnswer.safeParse(error).success)
        ? { status: 'not_found' }
        : { status: 'unreachable' };
    }
    // No actor: a server that answers NodeInfo is there and said no.
    const left = LOOKUP_TIMEOUT_MS - (Date.now() - started);
    const info = await until(
      signal,
      ctx.lookupNodeInfo(`https://${host}/`, { timeout: left }),
    ).catch(() => undefined);
    return info ? { status: 'not_found' } : { status: 'unreachable' };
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
