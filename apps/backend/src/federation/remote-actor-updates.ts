import { Inject, Injectable } from '@nestjs/common';
import type { InboxContext } from '@fedify/fedify';
import { isActor, type Update } from '@fedify/vocab';
import { ActorsService } from '../actors/actors.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
} from './federation.service.js';
import { InboxHandlers, objectOf } from './inbox.handlers.js';
import { toRemoteActor } from './remote-actor.js';

/**
 * A person or a group on another server changes their own profile: an
 * Update whose object is the actor that sends it. What it carries (name,
 * bio, avatar, cover) is read as when the actor was first seen
 * (`toRemoteActor()`) and stored over what was kept, so a field it leaves
 * out is cleared; the pictures are copied once stored (`actor.remote_stored`).
 * Only an actor stored here is refreshed: an Update does not bring in
 * someone no one here has met. Anyone's Update of another actor is dropped.
 */
@Injectable()
export class RemoteActorUpdates {
  constructor(
    private readonly actors: ActorsService,
    private readonly inbox: InboxHandlers,
    private readonly urls: InstanceUrls,
    @Inject(FEDERATION_SETTINGS)
    private readonly settings: FederationSettings,
  ) {}

  /**
   * True when the Update's object is an actor (taken or dropped here), false
   * when it is anything else, which is for RemotePosts.
   */
  async updated(ctx: InboxContext<void>, update: Update): Promise<boolean> {
    if (!update.actorId || !update.objectId) return false;
    const object = await objectOf(ctx, update);
    if (!isActor(object)) return false;
    if (object.id?.href !== update.actorId.href) {
      this.inbox.ignore(update, 'it updates another actor');
      return true;
    }
    const stored = await this.actors.findRemote(update.actorId.href);
    if (!stored) {
      this.inbox.ignore(update, 'its actor is not stored here');
      return true;
    }
    const input = await toRemoteActor(
      object,
      ctx.documentLoader,
      this.settings.allowInsecure,
    );
    if (
      !input ||
      input.domain === this.urls.domain ||
      input.type !== stored.type
    ) {
      this.inbox.ignore(update, 'its actor is unusable');
      return true;
    }
    await this.actors.upsertRemote(input);
    return true;
  }
}
