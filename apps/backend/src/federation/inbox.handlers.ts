import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { InboxContext } from '@fedify/fedify';
import {
  Accept,
  type Activity,
  Follow,
  getTypeId,
  isActor,
  Like,
  type Undo,
} from '@fedify/vocab';
import { Repository } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { newId } from '../common/ids.js';
import { FollowsService } from '../follows/follows.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { PostLike } from '../posts/post-like.entity.js';
import type { Post } from '../posts/post.entity.js';
import {
  type FederatedActor,
  FederatedActors,
} from './federated-actors.service.js';
import { FederatedPosts } from './federated-posts.service.js';
import { parseActorIdentifier } from './actor-identifier.js';
import { toRemoteActor } from './remote-actor.js';

/**
 * What other servers' activities do here. Fedify has already checked each
 * one's signature, and that its actor is who signed it, before a listener
 * runs. Follow, Like and their Undo are handled; anything else is logged by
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
    private readonly posts: FederatedPosts,
    @InjectRepository(PostLike) private readonly likes: Repository<PostLike>,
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

  /**
   * A remote actor likes a local post or comment other servers may see.
   * Liking twice is liking once.
   */
  async like(ctx: InboxContext<void>, like: Like): Promise<void> {
    if (!like.id || !like.actorId) return;
    const post = await this.localPost(ctx, like.objectId);
    if (!post) return this.ignore(like, 'its object is no post here');
    const author = await this.federated.findById(post.authorActorId);
    if (!author) return this.ignore(like, 'its object is no post here');
    const documentLoader = await ctx.getDocumentLoader({
      identifier: author.identifier,
    });
    const liker = await like.getActor({ documentLoader });
    if (!isActor(liker) || liker.id?.href !== like.actorId.href)
      return this.ignore(like, 'its actor is unknown');
    const input = await toRemoteActor(liker, documentLoader);
    if (!input || input.domain === this.urls.domain)
      return this.ignore(like, 'its actor is unusable');

    const remote = await this.actors.upsertRemote(input);
    const { raw } = await this.likes
      .createQueryBuilder()
      .insert()
      .values({ postId: post.id, actorId: remote.id, uri: like.id.href })
      .orIgnore()
      .returning('post_id')
      .execute();
    if ((raw as unknown[]).length > 0) {
      this.activity.record('federation.liked', {
        actorId: remote.id,
        postId: post.id,
      });
    }
  }

  /** Undo(Follow) ends the follow, Undo(Like) the like. Other undos are dropped. */
  async undo(ctx: InboxContext<void>, undo: Undo): Promise<void> {
    if (!undo.actorId) return;
    const object = await undo
      .getObject({ documentLoader: ctx.documentLoader, suppressError: true })
      .catch(() => null);
    if (object instanceof Like) return this.undoLike(ctx, undo, object);
    const follow = object;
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

  private async undoLike(
    ctx: InboxContext<void>,
    undo: Undo,
    like: Like,
  ): Promise<void> {
    // Only who liked takes their like back.
    if (like.actorId?.href !== undo.actorId?.href)
      return this.ignore(undo, 'its actor is not who liked');
    const [remote, post] = await Promise.all([
      this.actors.findRemote(undo.actorId!.href),
      this.localPost(ctx, like.objectId),
    ]);
    if (!remote || !post) return;
    const { affected } = await this.likes.delete({
      postId: post.id,
      actorId: remote.id,
    });
    if (affected) {
      this.activity.record('federation.unliked', {
        actorId: remote.id,
        postId: post.id,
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

  /** The live local post or comment `uri` names, if other servers may see it. */
  private async localPost(
    ctx: InboxContext<void>,
    uri: URL | null,
  ): Promise<Post | null> {
    const parsed = uri && ctx.parseUri(uri);
    if (parsed?.type !== 'object') return null;
    const post = await this.posts.find(parsed.values.id);
    return post && !post.deletedAt ? post : null;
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
