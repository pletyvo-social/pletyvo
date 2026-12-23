import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { parseAddress } from '../instance/address.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { logFailure } from './federation-logging.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
  FederationService,
} from './federation.service.js';
import { toRemoteActor } from './remote-actor.js';

/**
 * Who signed a request that Nest answers: another server asking, with an
 * HTTP Signature as servers sign what they fetch, for what is not for
 * everyone.
 */
@Injectable()
export class SignedRequests {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly actors: ActorsService,
    private readonly urls: InstanceUrls,
    @Inject(FEDERATION_SETTINGS) private readonly settings: FederationSettings,
    private readonly blocks: FederationBlocks,
  ) {}

  /**
   * The actor of another server whose key signed the request, stored here
   * (or refreshed) as other senders are. Null when the request has no
   * valid signature, when the key's owner can't be read or used, when
   * they are of this server (its own people ask through the client API),
   * and when their server is blocked.
   */
  async signer(req: Request): Promise<Actor | null> {
    const ctx = this.federation.requestContext(req);
    try {
      const owner = await ctx.getSignedKeyOwner();
      if (!owner) return null;
      const input = await toRemoteActor(
        owner,
        ctx.documentLoader,
        this.settings.allowInsecure,
      );
      if (!input || input.domain === this.urls.domain) return null;
      if (await this.blocks.isBlocked(input.domain)) return null;
      return await this.actors.upsertRemote(input);
    } catch (error) {
      // Their server didn't answer for the key: unverified, as unsigned.
      logFailure(this.logger, 'Reading who signed a request failed', error);
      return null;
    }
  }

  /**
   * Who asks through an API between Pletyvo servers (for groups, for
   * people): a person of another server whose key signed the request, one
   * with an address; null otherwise. Group moderators here name members by
   * that address, so a group, or someone without one, would be a member
   * nobody here could remove; and what a person may see goes by who they
   * are, which only a person is.
   */
  async person(req: Request): Promise<Actor | null> {
    const signer = await this.signer(req);
    return signer?.type === 'person' &&
      signer.username &&
      parseAddress(`@${signer.username}@${signer.domain}`)
      ? signer
      : null;
  }
}
