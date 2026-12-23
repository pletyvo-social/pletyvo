import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Outbox } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import { type Context, FetchError, type InboxContext } from '@fedify/fedify';
import {
  type Accept,
  type Activity,
  type Actor as ApActor,
  EmojiReact,
  Follow,
  getTypeId,
  isActor,
  Like,
  type Recipient,
  type Reject,
  type Undo,
} from '@fedify/vocab';
import { DataSource, type EntityManager, IsNull, Not } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import {
  ActorsService,
  type RemoteActorInput,
} from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { reactionEmojiSchema } from '../common/emoji.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { MessageReactionsService } from '../conversations/message-reactions.service.js';
import { isUniqueViolation } from '../common/database-errors.js';
import { Follow as FollowEntity } from '../follows/follow.entity.js';
import { FollowsService } from '../follows/follows.service.js';
import { parseAddress } from '../instance/address.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { lockLivePostOrComment } from '../posts/live-post-lock.js';
import { PostLike } from '../posts/post-like.entity.js';
import { PostReaction } from '../posts/post-reaction.entity.js';
import {
  type LikeEvent,
  POST_EVENTS,
  type ReactionEvent,
} from '../posts/post.events.js';
import { Post } from '../posts/post.entity.js';
import {
  type FederatedActor,
  FederatedActors,
} from './federated-actors.service.js';
import { FederatedPosts, postIdSchema } from './federated-posts.service.js';
import { logFailure } from './federation-logging.js';
import { followActivity, turnedDownFollow } from './federation-outbox.js';
import { parseActorIdentifier } from './actor-identifier.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
} from './federation.service.js';
import { RemoteFriendships } from './remote-friendships.js';
import { toRemoteActor } from './remote-actor.js';
import { toDate } from './temporal.js';
import { UndoneLike } from './undone-like.entity.js';

/**
 * What other servers' activities do here. Fedify has already checked each
 * one's signature, and that its actor is who signed it, before a listener
 * runs. Follow, Like and their Undo are handled, and Accept and Reject of
 * local people's Follows; what they do to friendships is RemoteFriendships'
 * part. Create, Update and Delete of posts are RemotePosts'. Anything else
 * is logged by type and dropped.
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
    private readonly friendships: RemoteFriendships,
    @Inject(FEDERATION_SETTINGS)
    private readonly settings: FederationSettings,
    private readonly outbox: Outbox<EntityManager>,
    private readonly conversations: ConversationsService,
    private readonly reactions: MessageReactionsService,
  ) {}

  /**
   * A remote actor follows a local one. Of a person, it is a friend request
   * from another person (RemoteFriendships.followed()); a group's follower
   * is stored, and accepted right away: the Accept is recorded in the
   * outbox with the follow, and sent once committed (FollowActivities). A
   * follow of a person other servers can't see is dropped without an
   * answer: they take no new requests from there (their actor shows only
   * their name, a small avatar and their keys, FederatedActors); unless it
   * answers their own request, a follow of someone they follow or asked,
   * which makes them friends. A
   * person whose address (`@name@server`) the friends API could not take
   * is turned down with a Reject, and nothing is stored: the person here
   * could never answer the request.
   */
  async follow(ctx: InboxContext<void>, follow: Follow): Promise<void> {
    if (!follow.id || !follow.actorId) return;
    const target = await this.localTarget(ctx, follow.objectId);
    if (!target || (target.hidden && !(await this.answers(follow, target))))
      return this.ignore(follow, 'its object is no actor here');
    const documentLoader = await ctx.getDocumentLoader({
      identifier: target.identifier,
    });
    const follower = await follow.getActor({ documentLoader });
    if (!isActor(follower) || follower.id?.href !== follow.actorId.href)
      return this.ignore(follow, 'its actor is unknown');
    const input = await toRemoteActor(
      follower,
      documentLoader,
      this.settings.allowInsecure,
    );
    if (!input || input.domain === this.urls.domain)
      return this.ignore(follow, 'its actor is unusable');

    if (target.actor.type === 'persona') {
      // A persona writes in its group; who wants its posts follows that.
      await this.turnDown(follow, follower, target);
      return this.ignore(follow, 'a persona takes no followers');
    }
    if (target.actor.type === 'person') {
      if (input.type !== 'person')
        return this.ignore(follow, 'only a person befriends a person');
      if (
        !input.username ||
        !parseAddress(`@${input.username}@${input.domain}`)
      ) {
        await this.turnDown(follow, follower, target);
        return this.ignore(follow, 'its actor has no usable address');
      }
      const remote = await this.actors.upsertRemote(input);
      // Checked again once the follows are locked: their request may be
      // withdrawn by now.
      if (!(await this.friendships.followed(follow, remote, target)))
        return this.ignore(follow, 'its object is no actor here');
      return;
    }
    const remote = await this.actors.upsertRemote(input);
    const followUri = follow.id.href;
    await this.db.transaction(async (manager) => {
      await this.follows.accept(remote.id, target.actor.id, followUri, manager);
      // An actor can follow, unfollow and follow again: each answer is new.
      // None goes to an inbox that isn't https: the follow stands here.
      await this.outbox.add(
        manager,
        followActivity({
          type: 'Accept',
          localActorId: target.actor.id,
          remoteActorId: remote.id,
          followUri,
        }),
      );
    });
    this.outbox.notify();
    this.activity.record('federation.followed', {
      actorId: remote.id,
      targetActorId: target.actor.id,
    });
  }

  /**
   * Answers `follow` of the local person `target` with a Reject, as the
   * person's answers to friend requests are sent, so the other server does
   * not wait for one. Recorded in the outbox on its own, with where to send
   * it (nothing of the follower is stored), and sent by FollowActivities in
   * no pair's turn: it tells of no change made here, so there is nothing
   * for it to wait on.
   */
  private async turnDown(
    follow: Follow,
    follower: Recipient,
    target: FederatedActor,
  ): Promise<void> {
    if (!follower.id || !follower.inboxId) return;
    const turnedDown = turnedDownFollow({
      localActorId: target.actor.id,
      follower: {
        uri: follower.id.href,
        inboxUrl: follower.inboxId.href,
        sharedInboxUrl: follower.endpoints?.sharedInbox?.href ?? null,
      },
      followUri: follow.id!.href,
    });
    await this.db.transaction(async (manager) => {
      await this.outbox.add(manager, turnedDown);
    });
    this.outbox.notify();
  }

  /**
   * A remote actor likes a local post or comment other servers may see,
   * when they may read it (`FederatedPosts.readableBy()`, of a comment's
   * post for a comment): one for friends, only a friend of its author.
   * Liking twice is liking once: another Like of it only changes which
   * Like's id the like keeps (the last one taken), and only an Undo of that
   * Like takes the like back (`undoLike()`). Also of a comment a person here
   * wrote in a group of the liker's server (`commentThere()`): its likes are
   * counted there, this one is kept to tell its author.
   */
  async like(ctx: InboxContext<void>, like: Like): Promise<void> {
    if (!like.id || !like.actorId) return;
    const uri = like.id.href;
    const actorUri = like.actorId.href;
    const post =
      (await this.localPost(ctx, like.objectId)) ??
      (await this.commentThere(like.objectId, like.actorId));
    if (!post) return this.ignore(like, 'its object is no post here');
    // Hidden from other servers or not: who may read it is checked below.
    const author = await this.federated.findById(post.authorActorId, {
      withHidden: true,
    });
    if (!author) return this.ignore(like, 'its object is no post here');
    const documentLoader = await ctx.getDocumentLoader({
      identifier: author.identifier,
    });
    const liker = await like.getActor({ documentLoader });
    if (!isActor(liker) || liker.id?.href !== like.actorId.href)
      return this.ignore(like, 'its actor is unknown');
    const input = await toRemoteActor(
      liker,
      documentLoader,
      this.settings.allowInsecure,
    );
    if (!input || input.domain === this.urls.domain)
      return this.ignore(like, 'its actor is unusable');

    const remote = await this.actors.upsertRemote(input);
    const read = post.replyToPostId
      ? await this.db.manager.findOneBy(Post, { id: post.replyToPostId })
      : post;
    if (!read || !(await this.posts.readableBy(read, remote)))
      return this.ignore(like, 'its actor may not read its object');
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

  /**
   * A remote actor reacts to a local comment other servers may see, when
   * they may read its post: one emoji as the content, as Pleroma, Akkoma
   * and Pletyvo send it. A custom `:shortcode:` emoji, more than one, or a
   * reaction to a post (only comments take them) is dropped. One reaction
   * a person: a later EmojiReact replaces theirs. An Undo of it that came
   * first (noted with the undone likes) keeps it out, as for a Like. Of a
   * comment in a group of the reactor's server too, as for a Like.
   */
  async emojiReact(ctx: InboxContext<void>, react: EmojiReact): Promise<void> {
    if (!react.id || !react.actorId)
      return this.ignore(react, 'it names no reaction');
    const emoji = reactionEmojiSchema.safeParse(react.content?.toString());
    if (!emoji.success) return this.ignore(react, 'its content is no emoji');
    const uri = react.id.href;
    const actorUri = react.actorId.href;
    const comment =
      (await this.localPost(ctx, react.objectId)) ??
      (await this.commentThere(react.objectId, react.actorId));
    if (!comment) return this.ignore(react, 'its object is no post here');
    if (!comment.replyToPostId)
      return this.ignore(react, 'its object is no comment');
    // Hidden from other servers or not: who may read it is checked below.
    const author = await this.federated.findById(comment.authorActorId, {
      withHidden: true,
    });
    if (!author) return this.ignore(react, 'its object is no post here');
    const documentLoader = await ctx.getDocumentLoader({
      identifier: author.identifier,
    });
    const reactor = await react.getActor({ documentLoader });
    if (!isActor(reactor) || reactor.id?.href !== actorUri)
      return this.ignore(react, 'its actor is unknown');
    const input = await toRemoteActor(
      reactor,
      documentLoader,
      this.settings.allowInsecure,
    );
    if (!input || input.domain === this.urls.domain)
      return this.ignore(react, 'its actor is unusable');

    const remote = await this.actors.upsertRemote(input);
    const read = await this.db.manager.findOneBy(Post, {
      id: comment.replyToPostId,
    });
    if (!read || !(await this.posts.readableBy(read, remote)))
      return this.ignore(react, 'its actor may not read its object');
    let stored: 'stored' | 'kept' | 'undone' | 'deleted';
    try {
      stored = await this.db.transaction(async (manager) => {
        await lockLike(manager, uri);
        if (await manager.existsBy(UndoneLike, { uri, actorUri })) {
          return 'undone';
        }
        // As for a Like: held live, a deletion waits and clears this too.
        if (!(await lockLivePostOrComment(manager, comment))) return 'deleted';
        const rows = (await manager.query(
          `INSERT INTO post_reactions (post_id, actor_id, emoji, uri, created_at)
           VALUES ($1, $2, $3, $4, now())
           ON CONFLICT (post_id, actor_id) DO UPDATE SET
             emoji = EXCLUDED.emoji, uri = EXCLUDED.uri, created_at = EXCLUDED.created_at
           WHERE post_reactions.uri IS DISTINCT FROM EXCLUDED.uri
           RETURNING post_id`,
          [comment.id, remote.id, emoji.data, uri],
        )) as unknown[];
        return rows.length > 0 ? 'stored' : 'kept';
      });
    } catch (error) {
      if (!isUniqueViolation(error, 'post_reactions_uri_key')) throw error;
      return this.ignore(react, 'its id names another reaction');
    }
    if (stored === 'undone') return this.ignore(react, 'it was undone');
    if (stored === 'deleted')
      return this.ignore(react, 'its object is no post here');
    if (stored === 'stored') {
      this.activity.record('federation.reacted', {
        actorId: remote.id,
        postId: comment.replyToPostId,
        commentId: comment.id,
      });
      this.events.emit(POST_EVENTS.reacted, {
        postId: comment.id,
        actorId: remote.id,
        emoji: emoji.data,
      } satisfies ReactionEvent);
    }
  }

  /**
   * A remote actor accepts a local person's Follow, named by its id (ours,
   * never fetched): only the actor it followed may.
   */
  async accept(_ctx: InboxContext<void>, accept: Accept): Promise<void> {
    if (!accept.actorId || !accept.objectId)
      return this.ignore(accept, 'it names no Follow');
    const found = await this.friendships.accepted(
      accept.actorId.href,
      accept.objectId.href,
    );
    if (!found) this.ignore(accept, 'its object is no follow of its actor');
  }

  /**
   * A remote actor turns down a local person's request, or ends their
   * follow, named by its id (ours, never fetched): only the actor it
   * followed may.
   */
  async reject(_ctx: InboxContext<void>, reject: Reject): Promise<void> {
    if (!reject.actorId || !reject.objectId)
      return this.ignore(reject, 'it names no Follow');
    const found = await this.friendships.rejected(
      reject.actorId.href,
      reject.objectId.href,
    );
    if (!found) this.ignore(reject, 'its object is no follow of its actor');
  }

  /**
   * Undo(Follow) ends the follow, Undo(Like) the like, Undo(EmojiReact) the
   * reaction. Other undos are dropped.
   */
  async undo(ctx: InboxContext<void>, undo: Undo): Promise<void> {
    if (!undo.actorId) return;
    const object = await objectOf(ctx, undo);
    if (object instanceof Like) return this.undoLike(ctx, undo, object);
    if (object instanceof EmojiReact)
      return this.undoReaction(ctx, undo, object);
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
    // Of a person: a request taken back, or a friendship ended.
    if (target.type === 'person')
      return this.friendships.undone(remote, target, follow.id?.href);
    if (await this.follows.remove(remote.id, target.id, follow.id?.href)) {
      this.activity.record('federation.unfollowed', {
        actorId: remote.id,
        targetActorId: target.id,
      });
    }
  }

  /**
   * Takes back the actor's reaction that `react` names: on a message stored
   * here, the one with its id, or any of theirs given no later than the
   * Undo says it was sent (a reaction changed, then taken back, before the
   * change came); on a local comment, `undoCommentReaction()`.
   */
  private async undoReaction(
    ctx: InboxContext<void>,
    undo: Undo,
    react: EmojiReact,
  ): Promise<void> {
    // Only who reacted takes their reaction back.
    if (!react.actorId || react.actorId.href !== undo.actorId?.href)
      return this.ignore(undo, 'its actor is not who reacted');
    if (!react.id || !react.objectId)
      return this.ignore(undo, 'its EmojiReact names no reaction');
    const message = await this.conversations.byUri(react.objectId.href);
    if (!message) return this.undoCommentReaction(ctx, undo, react);
    const reactor = await this.actors.findRemote(react.actorId.href);
    if (
      !(await this.reactions.removeRemote({
        message,
        actorUri: react.actorId.href,
        reactor,
        uri: react.id.href,
        before: undo.published ? toDate(undo.published) : null,
      }))
    )
      this.ignore(undo, 'its reaction is not here');
  }

  /**
   * Takes back the actor's reaction to a local comment, when it is the one
   * that EmojiReact gave (a later one stays). Every Undo is remembered, as
   * for likes, so an EmojiReact not stored yet stays undone.
   */
  private async undoCommentReaction(
    ctx: InboxContext<void>,
    undo: Undo,
    react: EmojiReact,
  ): Promise<void> {
    const postId = await this.likedPostId(ctx, react.objectId, undo.actorId!);
    if (!postId) return this.ignore(undo, 'its object is no post here');
    const uri = react.id!.href;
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
        .from(PostReaction)
        .where('post_id = :postId', { postId })
        .andWhere('uri = :uri', { uri })
        .andWhere(
          `actor_id = (SELECT "id" FROM "actors" WHERE "uri" = :actorUri AND "domain" IS NOT NULL)`,
          { actorUri },
        )
        .returning('post_id, actor_id, emoji')
        .execute();
      return (raw as { post_id: string; actor_id: string; emoji: string }[])[0];
    });
    if (!removed) return this.ignore(undo, 'its reaction is not here');
    this.activity.record('federation.unreacted', {
      actorId: removed.actor_id,
      commentId: removed.post_id,
    });
    this.events.emit(POST_EVENTS.unreacted, {
      postId: removed.post_id,
      actorId: removed.actor_id,
      emoji: removed.emoji,
    } satisfies ReactionEvent);
  }

  /**
   * Takes back the actor's like of the post that Like is of, when that Like
   * is the one the like keeps, and whatever became of the post since
   * (deleted likes are gone already). A late Undo of an earlier Like leaves
   * a newer one standing: which of two Likes is the newer can't be told from
   * the order they arrive in, but the one kept is the last one taken.
   * Every Undo is remembered, so a Like not stored yet stays undone.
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
    const postId = await this.likedPostId(ctx, like.objectId, undo.actorId!);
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
        .andWhere('uri = :uri', { uri })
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

  /**
   * Who sent the activity, fetched with `documentLoader`: a person on
   * another server, or the group `group` names (its id) when it may send
   * it, or null (logged). Stored (`upsertRemote()`) by the caller, once
   * what they sent is taken.
   */
  async sender(
    activity: Activity,
    documentLoader: Context<void>['documentLoader'],
    group?: string,
  ): Promise<{ actor: ApActor; input: RemoteActorInput } | null> {
    const actor = await activity.getActor({ documentLoader });
    if (!isActor(actor) || actor.id?.href !== activity.actorId?.href) {
      this.ignore(activity, 'its actor is unknown');
      return null;
    }
    const input = await toRemoteActor(
      actor,
      documentLoader,
      this.settings.allowInsecure,
    );
    if (
      !input ||
      input.domain === this.urls.domain ||
      !(
        input.type === 'person' ||
        (input.type === 'group' && input.uri === group)
      )
    ) {
      this.ignore(activity, 'its actor is unusable');
      return null;
    }
    return { actor, input };
  }

  /** Any activity no listener above takes. */
  ignore(activity: Activity, reason = 'not handled'): void {
    // The type only: ids and addresses would name people on other servers.
    const type = getTypeId(activity).href.replace(/^.*[#/]/, '');
    this.logger.log(`Ignored a ${type} activity: ${reason}`);
  }

  failed(error: Error): void {
    logFailure(this.logger, 'An inbox listener failed', error);
  }

  /** The local actor `uri` names, if other servers may see it. */
  /** The local actor `uri` names, hidden from other servers or not (`follow()` checks). */
  private async localTarget(
    ctx: InboxContext<void>,
    uri: URL | null,
  ): Promise<FederatedActor | null> {
    const parsed = uri && ctx.parseUri(uri);
    return parsed?.type === 'actor'
      ? this.federated.find(parsed.identifier, { withHidden: true })
      : null;
  }

  /**
   * Whether `follow` of the person `target` comes from someone they follow
   * or asked to be friends: known here, by the follow they made.
   */
  private async answers(
    follow: Follow,
    target: FederatedActor,
  ): Promise<boolean> {
    const follower = await this.actors.findRemote(follow.actorId!.href);
    return (
      !!follower &&
      this.db.manager.existsBy(FollowEntity, {
        followerActorId: target.actor.id,
        followedActorId: follower.id,
      })
    );
  }

  /**
   * The live comment `uri` names that a person here wrote in a group of
   * another server, which made it and tells its author's server of its
   * people's likes and reactions: taken from actors of that server alone.
   */
  private async commentThere(
    uri: URL | null,
    actorUri: URL,
  ): Promise<Post | null> {
    if (!uri || uri.origin !== actorUri.origin) return null;
    const comment = await this.db.manager.findOneBy(Post, {
      uri: uri.href,
      replyToPostId: Not(IsNull()),
      deletedAt: IsNull(),
    });
    const local =
      comment &&
      (await this.db.manager.existsBy(Actor, {
        id: comment.authorActorId,
        domain: IsNull(),
      }));
    return local ? comment : null;
  }

  /**
   * The id here of the post or comment `uri` names, for an Undo by
   * `actorUri` of a like or reaction: a local one's, or that of a comment in
   * a group of the actor's server (`commentThere()`), live or not.
   */
  private async likedPostId(
    ctx: InboxContext<void>,
    uri: URL | null,
    actorUri: URL,
  ): Promise<string | null> {
    const parsed = uri && ctx.parseUri(uri);
    if (parsed?.type === 'object')
      return postIdSchema.safeParse(parsed.values.id).data ?? null;
    if (!uri || uri.origin !== actorUri.origin) return null;
    const row = await this.db.manager.findOneBy(Post, { uri: uri.href });
    return row?.id ?? null;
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
 * What an activity is about (what an Undo takes back, what a Create
 * creates), fetched when it names it by its id only. Gone there (404,
 * 410), there's nothing left to act on. Any other failure is thrown:
 * Fedify notes an activity as done once its listener returns, and tries it
 * again later only when it throws.
 */
export async function objectOf(
  ctx: InboxContext<void>,
  activity: Activity,
): Promise<Awaited<ReturnType<Activity['getObject']>>> {
  try {
    return await activity.getObject({ documentLoader: ctx.documentLoader });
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
