import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { FetchError, type InboxContext } from '@fedify/fedify';
import {
  Accept,
  type Activity,
  Follow,
  getTypeId,
  isActor,
  Like,
  type Undo,
} from '@fedify/vocab';
import { DataSource, type EntityManager } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { isUniqueViolation } from '../common/database-errors.js';
import { newId } from '../common/ids.js';
import { FollowsService } from '../follows/follows.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { lockLivePostOrComment } from '../posts/live-post-lock.js';
import { PostLike } from '../posts/post-like.entity.js';
import { type LikeEvent, POST_EVENTS } from '../posts/post.events.js';
import type { Post } from '../posts/post.entity.js';
import {
  type FederatedActor,
  FederatedActors,
} from './federated-actors.service.js';
import { FederatedPosts, postIdSchema } from './federated-posts.service.js';
import { parseActorIdentifier } from './actor-identifier.js';
import { toRemoteActor } from './remote-actor.js';
import { UndoneLike } from './undone-like.entity.js';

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
    @InjectDataSource() private readonly db: DataSource,
    private readonly events: EventEmitter2,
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
   * Liking twice is liking once: another Like of it only changes which
   * Like's id the like keeps (the last one taken), and an Undo of any of
   * the actor's Likes of it takes the like back (`undoLike()`).
   */
  async like(ctx: InboxContext<void>, like: Like): Promise<void> {
    if (!like.id || !like.actorId) return;
    const uri = like.id.href;
    const actorUri = like.actorId.href;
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
    let stored: 'added' | 'kept' | 'undone' | 'deleted';
    try {
      stored = await this.db.transaction(async (manager) => {
        await lockLike(manager, uri);
        if (await manager.existsBy(UndoneLike, { uri, actorUri })) {
          return 'undone';
        }
        // The post may have been deleted, and its likes cleared, while who
        // liked was fetched: this like mustn't come back after that. Held
        // live, it makes a deletion wait and clear this one too.
        if (!(await lockLivePostOrComment(manager, post))) return 'deleted';
        const { raw } = await manager
          .createQueryBuilder()
          .insert()
          .into(PostLike)
          .values({ postId: post.id, actorId: remote.id, uri })
          .orUpdate(['uri'], ['post_id', 'actor_id'], {
            skipUpdateIfNoValuesChanged: true,
          })
          // `old` is the row an update found; none when this inserted.
          // RETURNING old.* needs PostgreSQL 18.
          .returning('old.post_id IS NULL AS "added"')
          .execute();
        const [row] = raw as { added: boolean }[];
        return row?.added ? 'added' : 'kept';
      });
    } catch (error) {
      if (!isUniqueViolation(error, 'post_likes_uri_key')) throw error;
      return this.ignore(like, 'its id names another like');
    }
    if (stored === 'undone') return this.ignore(like, 'it was undone');
    if (stored === 'deleted') {
      return this.ignore(like, 'its object is no post here');
    }
    if (stored === 'added') {
      this.activity.record('federation.liked', {
        actorId: remote.id,
        postId: post.id,
      });
      this.events.emit(POST_EVENTS.liked, {
        postId: post.id,
        actorId: remote.id,
      } satisfies LikeEvent);
    }
  }

  /** Undo(Follow) ends the follow, Undo(Like) the like. Other undos are dropped. */
  async undo(ctx: InboxContext<void>, undo: Undo): Promise<void> {
    if (!undo.actorId) return;
    const object = await undoneObject(ctx, undo);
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

  /**
   * Takes back the actor's like of the post that Like is of, whichever of
   * their Likes stored it, and whatever became of the post since (deleted
   * likes are gone already). Which of two Likes is the newer can't be told
   * from the order they arrive in, and an Undo says the actor doesn't like
   * it now (Mastodon and Misskey read it so too). Remembered for a Like
   * not stored yet.
   */
  private async undoLike(
    ctx: InboxContext<void>,
    undo: Undo,
    like: Like,
  ): Promise<void> {
    // Only who liked takes their like back.
    if (like.actorId?.href !== undo.actorId?.href)
      return this.ignore(undo, 'its actor is not who liked');
    if (!like.id) return this.ignore(undo, 'its Like has no id');
    const parsed = like.objectId && ctx.parseUri(like.objectId);
    const postId =
      parsed?.type === 'object'
        ? postIdSchema.safeParse(parsed.values.id).data
        : undefined;
    if (!postId) return this.ignore(undo, 'its object is no post here');
    const uri = like.id.href;
    const actorUri = undo.actorId!.href;
    const removed = await this.db.transaction(async (manager) => {
      await lockLike(manager, uri);
      await manager
        .createQueryBuilder()
        .insert()
        .into(UndoneLike)
        .values({ uri, actorUri })
        .orIgnore()
        .execute();
      const { raw } = await manager
        .createQueryBuilder()
        .delete()
        .from(PostLike)
        .where('post_id = :postId', { postId })
        .andWhere(
          `actor_id = (SELECT "id" FROM "actors" WHERE "uri" = :actorUri AND "domain" IS NOT NULL)`,
          { actorUri },
        )
        .returning('post_id, actor_id')
        .execute();
      return (raw as { post_id: string; actor_id: string }[])[0];
    });
    if (removed) {
      this.activity.record('federation.unliked', {
        actorId: removed.actor_id,
        postId: removed.post_id,
      });
      this.events.emit(POST_EVENTS.unliked, {
        postId: removed.post_id,
        actorId: removed.actor_id,
      } satisfies LikeEvent);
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

/**
 * What an Undo takes back, fetched when it names it by its id only. Gone
 * there (404, 410), there's nothing left to undo. Any other failure is
 * thrown: Fedify notes an activity as done once its listener returns, and
 * tries it again later only when it throws.
 */
async function undoneObject(
  ctx: InboxContext<void>,
  undo: Undo,
): Promise<Awaited<ReturnType<Undo['getObject']>>> {
  try {
    return await undo.getObject({ documentLoader: ctx.documentLoader });
  } catch (error) {
    const status =
      error instanceof FetchError ? error.response?.status : undefined;
    if (status === 404 || status === 410) return null;
    throw error;
  }
}

/**
 * Lets one Like or Undo of the Like `uri` names go at a time, until the
 * transaction ends. An Undo can run while its Like still fetches who sent
 * it, find nothing to delete, and the Like store its like after. With this
 * lock, either the Like waits until the Undo has noted itself (UndoneLike)
 * and finds the note, or the Undo waits and deletes the like. A number (a
 * hash of `uri`) is locked: there's no row to lock before either is stored.
 */
async function lockLike(manager: EntityManager, uri: string): Promise<void> {
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    uri,
  ]);
}
