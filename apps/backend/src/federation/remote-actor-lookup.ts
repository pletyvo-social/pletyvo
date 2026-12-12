import { Injectable, Logger } from '@nestjs/common';
import { isActor } from '@fedify/vocab';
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
    // One deadline for the whole lookup, so a slow server can't hold the
    // request past it by being slow at each step in turn.
    const deadline = Date.now() + LOOKUP_TIMEOUT_MS;
    const left = () => deadline - Date.now();
    const ctx = this.federation.context();
    let failed = false;
    const object = await ctx
      .lookupObject(`@${name}@${host}`, { signal: AbortSignal.timeout(left()) })
      .catch((error: unknown) => {
        this.logger.debug(`Lookup failed: ${String(error)}`);
        failed = true;
        return null;
      });
    // A lookup that broke off (timeout, network) says nothing about the person.
    if (failed || left() <= 0) return { status: 'unreachable' };
    if (isActor(object)) {
      const actor = await withDeadline(
        toRemoteActor(object, ctx.documentLoader),
        left(),
      ).catch(() => undefined);
      if (actor === undefined) return { status: 'unreachable' };
      if (actor) return { status: 'found', actor };
    }
    // No actor: a server that answers NodeInfo is there and said no.
    if (left() <= 0) return { status: 'unreachable' };
    const info = await ctx
      .lookupNodeInfo(`https://${host}/`, { timeout: left() })
      .catch(() => undefined);
    return info ? { status: 'not_found' } : { status: 'unreachable' };
  }
}

/** `work`, or a rejection once `ms` have passed without it. */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Lookup deadline passed')), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}
