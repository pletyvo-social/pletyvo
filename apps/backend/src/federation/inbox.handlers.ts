import { Injectable, Logger } from '@nestjs/common';
import type { InboxContext } from '@fedify/fedify';
import {
  Accept,
  type Activity,
  Follow,
  getTypeId,
  isActor,
  type Undo,
} from '@fedify/vocab';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { newId } from '../common/ids.js';
import { FollowsService } from '../follows/follows.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import {
  type FederatedActor,
  FederatedActors,
} from './federated-actors.service.js';
import { parseActorIdentifier } from './actor-identifier.js';
import { toRemoteActor } from './remote-actor.js';

/**
 * What other servers' activities do here. Fedify has already checked each
 * one's signature, and that its actor is who signed it, before a listener
 * runs. Follow and Undo(Follow) are handled; anything else is logged by
 * type and dropped.
 */
@Injectable()
export class InboxHandlers {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    private readonly follows: FollowsService,
    private readonly urls: InstanceUrls,
    private readonly activity: ActivityLog,
  ) {}

  /**
   * A remote actor follows a local one: stored, and accepted right away.
   * A follow of a person other servers can't see is dropped without an
   * answer, so it doesn't tell whether they exist.
   */
  async follow(ctx: InboxContext<void>, follow: Follow): Promise<void> {
    if (!follow.id || !follow.actorId) return;
    const target = await this.localTarget(ctx, follow.objectId);
    if (!target) return this.ignore(follow, 'its object is no actor here');
    const documentLoader = await ctx.getDocumentLoader({
      identifier: target.identifier,
    });
    const follower = await follow.getActor({ documentLoader });
    if (!isActor(follower) || follower.id?.href !== follow.actorId.href)
      return this.ignore(follow, 'its actor is unknown');
    const input = await toRemoteActor(follower, documentLoader);
    if (!input || input.domain === this.urls.domain)
      return this.ignore(follow, 'its actor is unusable');

    const remote = await this.actors.upsertRemote(input);
    await this.follows.accept(remote.id, target.actor.id, follow.id.href);
    const actorUri = ctx.getActorUri(target.identifier);
    await ctx.sendActivity(
      { identifier: target.identifier },
      follower,
      new Accept({
        // An actor can follow, unfollow and follow again: each answer is new.
        id: new URL(`#accepts/${newId()}`, actorUri),
        actor: actorUri,
        object: follow,
      }),
    );
    this.activity.record('federation.followed', {
      actorId: remote.id,
      targetActorId: target.actor.id,
    });
  }

  /** Undo(Follow): the follow ends. Other undos are dropped. */
  async undo(ctx: InboxContext<void>, undo: Undo): Promise<void> {
    if (!undo.actorId) return;
    const follow = await undo
      .getObject({ documentLoader: ctx.documentLoader, suppressError: true })
      .catch(() => null);
    if (!(follow instanceof Follow)) return this.ignore(undo, 'not a Follow');
    // Only the follower takes their follow back.
    if (follow.actorId?.href !== undo.actorId.href)
      return this.ignore(undo, 'its actor is not the follower');
    const [remote, target] = await Promise.all([
      this.actors.findRemote(undo.actorId.href),
      this.localActor(ctx, follow.objectId),
    ]);
    if (!remote || !target) return;
    if (await this.follows.remove(remote.id, target.id, follow.id?.href)) {
      this.activity.record('federation.unfollowed', {
        actorId: remote.id,
        targetActorId: target.id,
      });
    }
  }

  /** Any activity no listener above takes. */
  ignore(activity: Activity, reason = 'not handled'): void {
    // The type only: ids and addresses would name people on other servers.
    const type = getTypeId(activity).href.replace(/^.*[#/]/, '');
    this.logger.log(`Ignored a ${type} activity: ${reason}`);
  }

  failed(error: Error): void {
    this.logger.error('An inbox listener failed', error.stack);
  }

  /** The local actor `uri` names, if other servers may see it. */
  private async localTarget(
    ctx: InboxContext<void>,
    uri: URL | null,
  ): Promise<FederatedActor | null> {
    const parsed = uri && ctx.parseUri(uri);
    return parsed?.type === 'actor'
      ? this.federated.find(parsed.identifier)
      : null;
  }

  /** The local actor `uri` names, seen by others or not (to end a follow). */
  private async localActor(
    ctx: InboxContext<void>,
    uri: URL | null,
  ): Promise<Actor | null> {
    const parsed = uri && ctx.parseUri(uri);
    const ref =
      parsed?.type === 'actor' ? parseActorIdentifier(parsed.identifier) : null;
    const actor = ref && (await this.actors.findLocal(ref.name));
    return actor?.type === ref?.type ? actor : null;
  }
}
