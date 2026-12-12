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
    const ctx = this.federation.context();
    const object = await ctx
      .lookupObject(`@${name}@${host}`, {
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      })
      .catch((error: unknown) => {
        this.logger.debug(`Lookup failed: ${String(error)}`);
        return null;
      });
    if (isActor(object)) {
      const actor = await toRemoteActor(object, ctx.documentLoader);
      if (actor) return { status: 'found', actor };
    }
    // No actor: a server that answers NodeInfo is there and said no.
    const info = await ctx
      .lookupNodeInfo(`https://${host}/`, { timeout: LOOKUP_TIMEOUT_MS })
      .catch(() => undefined);
    return info ? { status: 'not_found' } : { status: 'unreachable' };
  }
}
