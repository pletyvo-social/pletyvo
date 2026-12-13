import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import type { InboxContext } from '@fedify/fedify';
import {
  type Actor as ApActor,
  type Create,
  type Delete,
  isActor,
  Note,
  PUBLIC_COLLECTION,
  type Update,
} from '@fedify/vocab';
import {
  DataSource,
  type EntityManager,
  In,
  IsNull,
  Repository,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import {
  ActorsService,
  type RemoteActorInput,
} from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { newId } from '../common/ids.js';
import {
  FRIEND_EVENTS,
  type FriendRemovedEvent,
} from '../friends/friend.events.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { deletePost } from '../posts/delete-post.js';
import { lockLivePostOrComment } from '../posts/live-post-lock.js';
import type { PostVisibility } from '../posts/post-options.js';
import { friendIdsSql } from '../posts/post-visibility.js';
import { POST_EVENTS, type PostEvent } from '../posts/post.events.js';
import { Post } from '../posts/post.entity.js';
import { FederatedPosts } from './federated-posts.service.js';
import { logFailure } from './federation-logging.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
} from './federation.service.js';
import { InboxHandlers, objectOf } from './inbox.handlers.js';
import { toRemoteActor } from './remote-actor.js';
import { readRemoteNote, type RemoteNote } from './remote-note.js';

/**
 * Posts of people on other servers, as their activities bring them: a
 * Create stores one, an Update changes its words, a Delete deletes it.
 * Only posts of people someone here follows are taken, each on its
 * author's own wall, so they show in their friends' feeds and open, like
 * and comment as local posts do (WallsService gives remote people walls).
 * Comments are taken from anyone who may read the post they reply to,
 * ours or a stored one (`commented()`).
 * Nothing about them goes on to other servers: they aren't ours to deliver
 * (FederationDelivery takes only posts other servers may see from here,
 * `whereFederable`, which no remote author's are), and no `post.created`
 * is emitted for them (a comment's `comment.created` tells its post's
 * author).
 *
 * A post for its author's friends (addressed to their followers) is taken
 * only when one of their friends is here, and read here by their friends
 * alone, as a local one is (`created()`). One for the people it names
 * alone, a direct message, never is. Their server sends its edits and its
 * deletion to their friends alone, so once nobody here is a friend of
 * theirs, it goes (`unfriended()`).
 */
@Injectable()
export class RemotePosts {
  private readonly logger = new Logger('Federation');

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(Actor) private readonly actorRows: Repository<Actor>,
    private readonly actors: ActorsService,
    private readonly federatedPosts: FederatedPosts,
    private readonly urls: InstanceUrls,
    private readonly inbox: InboxHandlers,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    @Inject(FEDERATION_SETTINGS)
    private readonly settings: FederationSettings,
  ) {}

  /**
   * A person on another server writes a post or a comment: a Note on their
   * server, attributed to them. A post (no reply) is taken when someone
   * here follows them, and one for their friends only when a friend of
   * theirs is here; a reply goes under what it replies to (`commented()`).
   * A post that quotes one here they may share is a share of it, as if
   * made here, and its author is told (`sharedPostOf()`).
   * Stored once, however often it comes (`store()`).
   */
  async created(ctx: InboxContext<void>, create: Create): Promise<void> {
    const actorUri = create.actorId;
    if (!actorUri || !create.objectId)
      return this.inbox.ignore(create, 'it names no object');
    // Before anything is fetched: it isn't theirs to send (`isTheirs()`
    // checks again what was fetched). Only their own server is asked.
    if (create.objectId.origin !== actorUri.origin)
      return this.inbox.ignore(create, 'its object is not its actor’s');
    const object = await objectOf(ctx, create);
    if (!(object instanceof Note))
      return this.inbox.ignore(create, 'its object is no Note');
    // A reply is a comment here, as long as a comment may be.
    const note = await readRemoteNote(
      object,
      object.replyTargetId ? 'comment' : 'post',
    );
    if (!note || !isTheirs(note, actorUri))
      return this.inbox.ignore(create, 'its object is not its actor’s');
    if (note.inReplyTo)
      return this.commented(ctx, create, note, note.inReplyTo);
    if (!(await this.followedHere(actorUri.href)))
      return this.inbox.ignore(create, 'nobody here follows its actor');

    const sender = await this.senderOf(ctx, create);
    if (!sender) return;
    const visibility = audienceOf(note, sender.actor.followersId);
    if (!visibility) return this.inbox.ignore(create, 'it is no post');
    // A `followers` post on its author's wall is read by the author's
    // friends here (PostPolicy.view, whereVisible), as local ones: kept
    // only when one of them is here.
    if (visibility === 'followers') {
      const known = await this.actors.findRemote(actorUri.href);
      if (!known || !(await this.befriendedHere(known.id, this.db.manager)))
        return this.inbox.ignore(create, 'nobody here is its actor’s friend');
    }

    const author = await this.actors.upsertRemote(sender.input);
    // A quote of a post here is a share of it, as one made here is: the
    // post shows under its words, without the line that names it.
    const shared = note.quote && (await this.sharedPostOf(note.quote, author));
    const id = newId();
    const stored = await this.store(
      this.db.manager,
      shared && note.shareWords ? { ...note, ...note.shareWords } : note,
      {
        id,
        authorActorId: author.id,
        wallActorId: author.id,
        visibility,
        replyToPostId: null,
        sharedPostId: shared ? shared.id : null,
      },
    );
    if (!stored)
      return this.inbox.ignore(create, 'its object is stored already');
    this.activity.record(
      shared ? 'federation.shared' : 'federation.post_received',
      { actorId: author.id, postId: id },
    );
    // Once stored: the author of what it shares is told (NotificationListeners).
    if (shared) {
      this.events.emit(POST_EVENTS.shared, { postId: id } satisfies PostEvent);
    }
  }

  /**
   * A person on another server comments on a post here, one of ours or one
   * stored from another server, or on one of its comments: comments have
   * none here, so it goes under the post. Taken when its author may read
   * the post (`FederatedPosts.readableBy()`): a public one, one for friends
   * when they are a friend of its wall's owner, or one stored from their
   * own server, which decides who reads it. Not on a group's wall: people on
   * other servers aren't members of groups here (LATER). A comment is read
   * by whoever reads its post, so a reply is taken only if it is for them
   * too (`FederatedPosts.isForReadersOf()`): for everyone (`as:Public` in
   * its `to` or `cc`; unlisted is too), or, to a post that isn't public,
   * for its author's followers, as Pletyvo addresses those
   * (FederatedPosts.notes()). One for the people it names alone, or for its
   * own author's followers, isn't.
   * Written while the post is held live, as local comments are, so its
   * deletion takes the comment with it. Its post's author is told
   * (`comment.created`).
   */
  private async commented(
    ctx: InboxContext<void>,
    create: Create,
    note: RemoteNote,
    inReplyTo: string,
  ): Promise<void> {
    const post = await this.repliedTo(inReplyTo);
    if (!post) return this.inbox.ignore(create, 'it replies to no post here');
    const wall = await this.actorRows.findOneBy({ id: post.wallActorId });
    if (wall?.type !== 'person')
      return this.inbox.ignore(create, 'it replies on a group’s wall');
    if (
      !(await this.federatedPosts.isForReadersOf(ctx, post, note.addressedTo))
    )
      return this.inbox.ignore(create, 'it is not for its post’s readers');
    const sender = await this.senderOf(ctx, create);
    if (!sender) return;
    const author = await this.actors.upsertRemote(sender.input);
    if (!(await this.federatedPosts.readableBy(post, author)))
      return this.inbox.ignore(create, 'its actor may not read its post');

    const id = newId();
    const stored = await this.db.transaction(async (manager) => {
      if (!(await lockLivePostOrComment(manager, post))) return 'gone';
      const inserted = await this.store(manager, note, {
        id,
        authorActorId: author.id,
        wallActorId: post.wallActorId,
        visibility: post.visibility,
        replyToPostId: post.id,
      });
      return inserted ? 'stored' : 'kept';
    });
    if (stored === 'gone')
      return this.inbox.ignore(create, 'it replies to no post here');
    if (stored === 'kept')
      return this.inbox.ignore(create, 'its object is stored already');
    this.activity.record('federation.commented', {
      actorId: author.id,
      postId: post.id,
      commentId: id,
    });
    // Once committed: its post's author is told (NotificationListeners).
    this.events.emit(POST_EVENTS.commented, {
      postId: id,
    } satisfies PostEvent);
  }

  /**
   * Its author edits a post stored here: its words change, as the Note
   * reads now (fetched when the Update names it by id only), and it reads
   * as edited, when the Note says (`updated`). Only its words: an edit that
   * would make it for other people or put it under something else is
   * dropped (`staysInPlace()`), and a share stays a share of what it shares.
   */
  async updated(ctx: InboxContext<void>, update: Update): Promise<void> {
    if (!update.actorId || !update.objectId)
      return this.inbox.ignore(update, 'it names no object');
    const post = await this.ownPost(update.actorId.href, update.objectId.href);
    if (!post || post.deletedAt)
      return this.inbox.ignore(update, 'its object is no post of its actor');
    const object = await objectOf(ctx, update);
    if (!(object instanceof Note))
      return this.inbox.ignore(update, 'its object is no Note');
    const note = await readRemoteNote(
      object,
      post.replyToPostId ? 'comment' : 'post',
    );
    if (!note || note.uri !== post.uri || !isTheirs(note, update.actorId))
      return this.inbox.ignore(update, 'its object is not its actor’s');
    if (!(await this.staysInPlace(ctx, update, post, note)))
      return this.inbox.ignore(update, 'it changes whom its object is for');
    // A share keeps its words without the line that names what it shares.
    const words = (post.sharedPostId && note.shareWords) || note;
    // Deleted meanwhile, it stays deleted.
    const { affected } = await this.posts
      .createQueryBuilder()
      .update(Post)
      .set({
        contentSource: words.text,
        contentHtml: words.html,
        // When its server says it was edited, but never before it was
        // written nor later than now (LEAST() skips a null: now).
        editedAt: () =>
          'GREATEST(created_at, LEAST(CAST(:updated AS timestamptz), now()))',
      })
      .setParameter('updated', note.updated)
      .where({ id: post.id, deletedAt: IsNull() })
      .execute();
    if (!affected)
      return this.inbox.ignore(update, 'its object is no post of its actor');
    this.record('updated', post);
  }

  /**
   * Its author deletes a post (or a comment) stored here, named by its id:
   * a Tombstone, a Note or a bare id alike, never fetched. It goes as a
   * local one does (`deletePost()`), and what was told about it with it.
   * A Delete of anything else (an actor, something never stored) is
   * dropped.
   */
  async deleted(_ctx: InboxContext<void>, activity: Delete): Promise<void> {
    if (!activity.actorId || !activity.objectId)
      return this.inbox.ignore(activity, 'it names no object');
    const post = await this.ownPost(
      activity.actorId.href,
      activity.objectId.href,
    );
    if (!post)
      return this.inbox.ignore(activity, 'its object is no post of its actor');
    const deleted = await this.db.transaction((manager) =>
      deletePost(manager, post),
    );
    if (!deleted)
      return this.inbox.ignore(activity, 'its object is deleted already');
    this.record('deleted', post);
    // Once committed: notifications about it go (NotificationListeners).
    this.events.emit(
      post.replyToPostId ? POST_EVENTS.commentDeleted : POST_EVENTS.deleted,
      { postId: post.id } satisfies PostEvent,
    );
  }

  /**
   * A friendship between a person here and one on another server ended,
   * whichever side ended it (FriendsService, RemoteFriendships). Once nobody
   * here is a friend of theirs, their posts for friends stored here go, as
   * their deletion takes them (`deletePost()`: comments, likes, and what
   * was told about them): their server sends edits and deletions to their
   * friends alone, so none would reach here any more, and a later
   * friendship would bring back a post they may have deleted since. A
   * friendship that starts meanwhile waits for the remote actor's row
   * (FollowsService.lock()), so it isn't missed; inserts that only refer
   * to the row (a like, a comment) don't. Deleting again finds nothing, so
   * running twice changes nothing.
   */
  @OnEvent(FRIEND_EVENTS.removed)
  async unfriended({
    actorId,
    otherActorId,
  }: FriendRemovedEvent): Promise<void> {
    try {
      const pair = await this.actorRows.findBy({
        id: In([actorId, otherActorId]),
      });
      const remote = pair.find((actor) => actor.domain !== null);
      if (!remote || !pair.some((actor) => actor.domain === null)) return;
      const deleted = await this.db.transaction(async (manager) => {
        await manager.query(
          'SELECT id FROM actors WHERE id = $1 FOR NO KEY UPDATE',
          [remote.id],
        );
        if (await this.befriendedHere(remote.id, manager)) return [];
        const posts = await manager.findBy(Post, {
          authorActorId: remote.id,
          visibility: 'followers',
          replyToPostId: IsNull(),
          deletedAt: IsNull(),
        });
        const gone: Post[] = [];
        for (const post of posts) {
          if (await deletePost(manager, post)) gone.push(post);
        }
        return gone;
      });
      // Once committed: notifications about them go (NotificationListeners).
      for (const post of deleted) {
        this.events.emit(POST_EVENTS.deleted, {
          postId: post.id,
        } satisfies PostEvent);
      }
    } catch (error) {
      // The friendship has ended either way; the posts stay unread, as
      // nobody here may read them.
      logFailure(this.logger, 'Forgetting posts for friends failed', error);
    }
  }

  /**
   * Whether the edited Note is where its Create would have had to be for
   * the stored post or comment: a post still replies to nothing, and is for
   * the same people (`audienceOf()`; for friends, its author is fetched for their
   * followers collection); a comment still under the same post, and still
   * for its readers (`FederatedPosts.isForReadersOf()`).
   */
  private async staysInPlace(
    ctx: InboxContext<void>,
    update: Update,
    post: Post,
    note: RemoteNote,
  ): Promise<boolean> {
    if (post.replyToPostId) {
      const parent = note.inReplyTo && (await this.repliedTo(note.inReplyTo));
      return (
        !!parent &&
        parent.id === post.replyToPostId &&
        (await this.federatedPosts.isForReadersOf(
          ctx,
          parent,
          note.addressedTo,
        ))
      );
    }
    if (note.inReplyTo) return false;
    if (post.visibility === 'public')
      return note.addressedTo.includes(PUBLIC_COLLECTION.href);
    const actor = await update.getActor({
      documentLoader: ctx.documentLoader,
    });
    const followers =
      isActor(actor) && actor.id?.href === update.actorId?.href
        ? actor.followersId
        : null;
    return audienceOf(note, followers) === post.visibility;
  }

  /** Whether a local person follows the remote actor `uri` names (accepted). */
  private followedHere(uri: string): Promise<boolean> {
    return this.actorRows
      .createQueryBuilder('actor')
      .where('actor.uri = :uri', { uri })
      .andWhere('actor.domain IS NOT NULL')
      .andWhere(
        `EXISTS (SELECT 1 FROM "follows" "follow"
          JOIN "actors" "follower"
            ON "follower"."id" = "follow"."follower_actor_id"
           AND "follower"."domain" IS NULL
          WHERE "follow"."followed_actor_id" = actor.id
            AND "follow"."status" = 'accepted')`,
      )
      .getExists();
  }

  /** Whether a local person is a friend of the remote actor `remoteId`. */
  private befriendedHere(
    remoteId: string,
    manager: EntityManager,
  ): Promise<boolean> {
    return manager
      .createQueryBuilder(Actor, 'local')
      .where('local.domain IS NULL')
      .andWhere(`local.id IN (${friendIdsSql('remoteId')})`, { remoteId })
      .getExists();
  }

  /**
   * Who sent the Create, fetched: a person on another server, or null
   * (logged). Stored (`upsertRemote()`) once what they sent is taken.
   */
  private async senderOf(
    ctx: InboxContext<void>,
    create: Create,
  ): Promise<{ actor: ApActor; input: RemoteActorInput } | null> {
    const actor = await create.getActor({
      documentLoader: ctx.documentLoader,
    });
    if (!isActor(actor) || actor.id?.href !== create.actorId?.href) {
      this.inbox.ignore(create, 'its actor is unknown');
      return null;
    }
    const input = await toRemoteActor(
      actor,
      ctx.documentLoader,
      this.settings.allowInsecure,
    );
    if (
      !input ||
      input.domain === this.urls.domain ||
      input.type !== 'person'
    ) {
      this.inbox.ignore(create, 'its actor is unusable');
      return null;
    }
    return { actor, input };
  }

  /**
   * Stores the Note as a post or a comment (`fields`; a share names what it
   * shares), dated when it says it was written, but never later than now.
   * False when it is stored already.
   */
  private async store(
    manager: EntityManager,
    note: RemoteNote,
    fields: Pick<
      Post,
      'id' | 'authorActorId' | 'wallActorId' | 'visibility' | 'replyToPostId'
    > &
      Partial<Pick<Post, 'sharedPostId'>>,
  ): Promise<boolean> {
    const { raw } = await manager
      .createQueryBuilder()
      .insert()
      .into(Post)
      .values({
        ...fields,
        uri: note.uri,
        contentSource: note.text,
        contentHtml: note.html,
        // LEAST() skips a null: now, when the Note gives no date.
        createdAt: () => 'LEAST(CAST(:published AS timestamptz), now())',
      })
      .setParameter('published', note.published)
      // A uri taken (posts_uri_key): sent again, or by another Create.
      .orIgnore()
      .returning('id')
      .execute();
    return (raw as unknown[]).length > 0;
  }

  /**
   * The post a quote of `uri` shares, as a share made here would
   * (PostsService.share()): a post of someone here that `sharer` may share
   * (`isShareableBy()`); for a share, what it shares, if they may share
   * that. Null for anything else: the quote stays a post of its own, whose
   * words name what it quotes.
   */
  private async sharedPostOf(uri: string, sharer: Actor): Promise<Post | null> {
    const quoted = await this.posts.findOneBy({ uri });
    if (
      !quoted ||
      !(await this.actorRows.existsBy({
        id: quoted.authorActorId,
        domain: IsNull(),
      })) ||
      !(await this.isShareableBy(quoted, sharer))
    ) {
      return null;
    }
    if (!quoted.sharedPostId) return quoted;
    const original = await this.posts.findOneBy({ id: quoted.sharedPostId });
    return original && (await this.isShareableBy(original, sharer))
      ? original
      : null;
  }

  /**
   * Whether `sharer` may share the post: a live public post, not a comment
   * (PostPolicy.share), that they may read (`FederatedPosts.readableBy()`:
   * its people are open to other servers).
   */
  private async isShareableBy(post: Post, sharer: Actor): Promise<boolean> {
    return (
      !post.deletedAt &&
      post.visibility === 'public' &&
      !post.replyToPostId &&
      (await this.federatedPosts.readableBy(post, sharer))
    );
  }

  /**
   * The live post `uri` names, here or stored from another server; for a
   * comment, the post it is under.
   */
  private async repliedTo(uri: string): Promise<Post | null> {
    const named = await this.posts.findOneBy({ uri });
    const post = named?.replyToPostId
      ? await this.posts.findOneBy({ id: named.replyToPostId })
      : named;
    return post && !post.deletedAt ? post : null;
  }

  /** The stored post `uri` names, if the remote actor `actorUri` names wrote it. */
  private async ownPost(actorUri: string, uri: string): Promise<Post | null> {
    const author = await this.actors.findRemote(actorUri);
    return author && this.posts.findOneBy({ uri, authorActorId: author.id });
  }

  /** Ids only; a comment's `postId` is the post it is under. */
  private record(change: 'updated' | 'deleted', post: Post): void {
    const actorId = post.authorActorId;
    if (post.replyToPostId) {
      this.activity.record(`federation.comment_${change}`, {
        actorId,
        postId: post.replyToPostId,
        commentId: post.id,
      });
      return;
    }
    this.activity.record(`federation.post_${change}`, {
      actorId,
      postId: post.id,
    });
  }
}

/**
 * Whether the Note is the actor's own: on their server (its id has the
 * actor's origin), and attributed to them. Anyone may name anyone as
 * author; only a server speaks for its own objects.
 */
function isTheirs(note: RemoteNote, actorUri: URL): boolean {
  return (
    new URL(note.uri).origin === actorUri.origin &&
    note.authorUri === actorUri.href
  );
}

/**
 * Whom a post from another server is for, as its Note is addressed (`to`
 * and `cc`): everyone (`as:Public`), or its author's followers (`followers`,
 * their friends for a person here). Neither named, it is for the people it
 * names alone, a direct message: no post (null).
 */
function audienceOf(
  note: RemoteNote,
  followers: URL | null,
): PostVisibility | null {
  if (note.addressedTo.includes(PUBLIC_COLLECTION.href)) return 'public';
  if (followers && note.addressedTo.includes(followers.href))
    return 'followers';
  return null;
}
