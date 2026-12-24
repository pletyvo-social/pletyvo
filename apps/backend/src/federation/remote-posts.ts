import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { OnOutboxMessage, Outbox } from '@nestjs/outbox';
import { FetchError, type InboxContext } from '@fedify/fedify';
import {
  type Actor as ApActor,
  type Create,
  type Delete,
  isActor,
  Note,
  Object as ApObject,
  PUBLIC_COLLECTION,
  type Remove,
  type Update,
} from '@fedify/vocab';
import {
  DataSource,
  type EntityManager,
  IsNull,
  Not,
  Repository,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import {
  ActorsService,
  type RemoteActorInput,
} from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { newId, newIdAt } from '../common/ids.js';
import { deletePost } from '../posts/delete-post.js';
import { lockLivePostOrComment } from '../posts/live-post-lock.js';
import type { PostVisibility } from '../posts/post-options.js';
import { GroupMember } from '../groups/group-member.entity.js';
import { POST_EVENTS, type PostEvent } from '../posts/post.events.js';
import { PostMedia } from '../posts/post-media.entity.js';
import { Post } from '../posts/post.entity.js';
import { BetweenServers } from './between-servers.js';
import {
  consumer,
  QUOTED_POST_TOPIC,
  type QuotedPostKept,
  quotedPostKept,
} from './federation-outbox.js';
import { FederatedPosts } from './federated-posts.service.js';
import { FederationService } from './federation.service.js';
import { InboxHandlers, objectOf } from './inbox.handlers.js';
import { befriendedHere, lockBefriendedHere } from './posts-for-friends.js';
import { removeCopiedPictures } from '../media/media.cleanup.js';
import { GroupPeers } from './group-peers.js';
import { Budget, LATER } from './relay-budget.js';
import { readRemoteNote, type RemoteNote } from './remote-note.js';
import { RemotePostPicturesJobs } from './remote-post-pictures.jobs.js';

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
 * theirs, it goes with the friendship that ended last
 * (`forgetPostsForFriends()`).
 */
@Injectable()
export class RemotePosts {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
    @InjectRepository(Actor) private readonly actorRows: Repository<Actor>,
    private readonly actors: ActorsService,
    private readonly federatedPosts: FederatedPosts,
    private readonly inbox: InboxHandlers,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    private readonly pictures: RemotePostPicturesJobs,
    private readonly federation: FederationService,
    private readonly servers: BetweenServers,
    private readonly peers: GroupPeers,
    private readonly outbox: Outbox<EntityManager>,
  ) {}

  /**
   * A person on another server writes a post or a comment: a Note on their
   * server, attributed to them. A post (no reply) is taken when someone
   * here follows them, and one for their friends only when a friend of
   * theirs is here; a reply goes under what it replies to (`commented()`).
   * A post that quotes one they may share is a share of it, as if made
   * here (`quotedPost()`), and its author here is told. One on the wall of
   * someone else on their server goes on that wall (`personWallOf()`). A
   * group of another server writes on its own wall as itself, from its own actor.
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
    if (note && !note.inReplyTo && note.authorUri !== actorUri.href)
      return this.createdForMember(ctx, create, note, actorUri);
    if (!note || !isTheirs(note, actorUri))
      return this.inbox.ignore(create, 'its object is not its actor’s');
    if (note.inReplyTo) return this.commented(ctx, create, note);
    // On the wall of a group of its own server that people here are
    // members of: kept for them, whoever follows its author.
    const group = await this.groupWallOf(note);
    const wall = group ? null : await this.personWallOf(note);
    if (!group && !wall && !(await this.followedHere(actorUri.href)))
      return this.inbox.ignore(create, 'nobody here follows its actor');

    // What the group writes as itself comes from the group.
    const sender = await this.senderOf(ctx, create, group?.actor.uri);
    if (!sender) return;
    const visibility = group
      ? group.visibility
      : audienceOf(note, sender.actor.followersId);
    if (!visibility) return this.inbox.ignore(create, 'it is no post');
    // A `followers` post on its author's wall is read by the author's
    // friends here (PostPolicy.view, whereVisible), as local ones: kept
    // only when one of them is here.
    const unfriended = () =>
      this.inbox.ignore(create, 'nobody here is its actor’s friend');
    if (visibility === 'followers' && !group) {
      const known = await this.actors.findRemote(actorUri.href);
      if (!known || !(await befriendedHere(this.db.manager, known.id)))
        return unfriended();
    }

    const author = await this.actors.upsertRemote(sender.input);
    // A quote of a post is a share of it, as one made here is: the post
    // shows under its words, without the line that names it. One that may
    // still be had (`QuoteLater`) has Fedify bring the Create again.
    const shared =
      note.quote && (await this.quotedPost(note.quote, author, new Budget()));
    const id = newId();
    const store = (manager: EntityManager) =>
      this.store(
        manager,
        shared && note.shareWords ? { ...note, ...note.shareWords } : note,
        {
          id,
          authorActorId: author.id,
          wallActorId: group ? group.actor.id : (wall?.id ?? author.id),
          visibility,
          replyToPostId: null,
          sharedPostId: shared ? shared.id : null,
        },
      );
    // For friends: checked again as it is stored, held so a friendship
    // that ends meanwhile either comes first, and it isn't stored, or
    // waits, and takes it with the rest (`lockBefriendedHere()`).
    // For a group's members: checked again as it is stored, the group's
    // row held, so the last member here leaving meanwhile comes first, and
    // it isn't stored, or waits, and takes it with the rest
    // (RemoteGroupMemberships.forget()).
    const stored =
      visibility === 'followers' && group
        ? await this.db.transaction(async (manager) =>
            (await lockMemberHere(manager, group.actor.id))
              ? store(manager)
              : null,
          )
        : visibility === 'followers'
          ? await this.db.transaction(async (manager) =>
              (await lockBefriendedHere(manager, author.id))
                ? store(manager)
                : null,
            )
          : await store(this.db.manager);
    if (stored === null && group)
      return this.inbox.ignore(create, 'nobody here is a member of its group');
    if (stored === null) return unfriended();
    if (!stored)
      return this.inbox.ignore(create, 'its object is stored already');
    this.activity.record(
      shared ? 'federation.shared' : 'federation.post_received',
      { actorId: author.id, postId: id },
    );
    if (!shared) await this.queuePictures(id, note, null);
    // Once stored: the author of what it shares is told (NotificationListeners).
    if (shared) {
      this.events.emit(POST_EVENTS.shared, { postId: id } satisfies PostEvent);
    }
  }

  /**
   * A group on another server sends a post one of its members on a third
   * server wrote on its wall: that member's server made none, and the
   * group's has no key of theirs, so the group signs it, and its word for
   * who wrote it is taken, on its own wall alone (as when its wall is read,
   * RemoteWallPosts.keep()). Never for people of its own server, who sign
   * what they write, nor for people here: what they write there is kept as
   * they send it. Taken while someone here is an active member.
   */
  private async createdForMember(
    ctx: InboxContext<void>,
    create: Create,
    note: RemoteNote,
    groupUri: URL,
  ): Promise<void> {
    const group = await this.groupWallOf(note);
    if (
      group?.actor.uri !== groupUri.href ||
      new URL(note.uri).origin !== groupUri.origin ||
      new URL(note.authorUri).origin === groupUri.origin
    )
      return this.inbox.ignore(create, 'its object is not its actor’s');
    if (!(await this.senderOf(ctx, create, group.actor.uri))) return;
    if (await this.posts.existsBy({ uri: note.uri }))
      return this.inbox.ignore(create, 'its object is stored already');
    // None on a blocked server.
    const author = await this.servers.actorOrLater(
      note.authorUri,
      new Budget(),
    );
    if (author === LATER) throw new AuthorLater();
    if (author?.type !== 'person' || author.domain === null)
      return this.inbox.ignore(create, 'its author can’t be taken');
    const id = newId();
    const stored = await this.db.transaction(async (manager) =>
      (await lockMemberHere(manager, group.actor.id))
        ? this.store(manager, note, {
            id,
            authorActorId: author.id,
            wallActorId: group.actor.id,
            visibility: group.visibility,
            replyToPostId: null,
          })
        : null,
    );
    if (stored === null)
      return this.inbox.ignore(create, 'nobody here is a member of its group');
    if (!stored)
      return this.inbox.ignore(create, 'its object is stored already');
    this.activity.record('federation.post_received', {
      actorId: author.id,
      postId: id,
    });
    await this.queuePictures(id, note, null);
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
  ): Promise<void> {
    const { post, comment } = await this.repliedTo(note);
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
        replyToCommentId: comment?.id ?? null,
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
    await this.queuePictures(id, note, null);
    // Once committed: its post's author is told (NotificationListeners).
    this.events.emit(POST_EVENTS.commented, {
      postId: id,
    } satisfies PostEvent);
  }

  /**
   * Keeps a comment that the server of the group whose wall `post` is on
   * says `author`, of another server than this, wrote there
   * (RemoteGroupNotices); the one kept already as it is.
   */
  async keepComment(
    post: Post,
    author: Actor,
    note: RemoteNote,
  ): Promise<Post | null> {
    const { comment } = await this.repliedTo(note);
    const id = newId();
    const stored = await this.db.transaction(
      async (manager) =>
        (await lockLivePostOrComment(manager, post)) &&
        this.store(manager, note, {
          id,
          authorActorId: author.id,
          wallActorId: post.wallActorId,
          visibility: post.visibility,
          replyToPostId: post.id,
          replyToCommentId:
            comment?.replyToPostId === post.id ? comment.id : null,
        }),
    );
    if (stored) await this.queuePictures(id, note, null);
    return this.posts.findOneBy({ uri: note.uri });
  }

  /**
   * Its author edits a post stored here: its words change, as the Note
   * reads now (fetched when the Update names it by id only), and it reads
   * as edited, when the Note says (`updated`); an edit older than the one
   * it has, come late, changes nothing (`edit()`). It stays where it is
   * (`staysInPlace()`): an edit that would put it under something else,
   * make it share something else or make it for more people is dropped,
   * and a share keeps its words without the line that names what it
   * shares. One that makes it for fewer people is followed: a public post
   * now for its author's friends is kept for them while one of them is
   * here (`narrow()`); otherwise it goes, as their deletion of it would, as
   * does a post now for the people it names alone, or a comment no longer
   * for its post's readers.
   */
  async updated(ctx: InboxContext<void>, update: Update): Promise<void> {
    if (!update.actorId || !update.objectId)
      return this.inbox.ignore(update, 'it names no object');
    const { href: actorUri } = update.actorId;
    const { href: uri } = update.objectId;
    const post =
      (await this.ownPost(actorUri, uri)) ??
      (await this.postOfMember(actorUri, uri));
    if (!post || post.deletedAt)
      return this.inbox.ignore(update, 'its object is no post of its actor');
    const object = await objectOf(ctx, update);
    if (!(object instanceof Note))
      return this.inbox.ignore(update, 'its object is no Note');
    const note = await readRemoteNote(
      object,
      post.replyToPostId ? 'comment' : 'post',
    );
    const author = await this.actorRows.findOneByOrFail({
      id: post.authorActorId,
    });
    if (note?.uri !== post.uri || note.authorUri !== author.uri)
      return this.inbox.ignore(update, 'its object is not its actor’s');
    const place = await this.staysInPlace(ctx, update, post, note);
    if (!place)
      return this.inbox.ignore(update, 'it changes its object’s place');
    // A share keeps its words without the line that names what it shares.
    const said = (post.sharedPostId && note.shareWords) || note;
    const { change, revision } = await this.db.transaction(async (manager) => {
      // With all its pictures copied here already, it needs no link to
      // them; with some, it keeps it. An edit here changes words alone, so
      // as many are the same ones.
      const copied =
        !post.sharedPostId &&
        !!note.pictured &&
        (await manager.countBy(PostMedia, { postId: post.id })) >=
          note.pictured.pictures.length;
      const words = (copied && note.pictured?.words) || said;
      const result =
        place === 'same'
          ? (await this.edit(manager, post, words, note.updated)) &&
            ('updated' as const)
          : await this.narrow(manager, post, words, note.updated, place);
      if (result === 'updated' && !note.attached)
        await removeCopiedPictures(manager, post.id);
      // The date this edit stored, read while its row is still held, for
      // the copies of its pictures still to make.
      const edited =
        result === 'updated' && note.pictured && !post.sharedPostId && !copied
          ? await manager.findOneBy(Post, { id: post.id })
          : null;
      return { change: result, revision: edited?.editedAt?.getTime() };
    });
    // Deleted meanwhile, it stays deleted.
    if (!change)
      return this.inbox.ignore(update, 'its object is deleted or edited later');
    this.record(change, post);
    if (revision !== undefined)
      await this.queuePictures(post.id, note, revision);
    // Once committed: notifications about it go (NotificationListeners).
    if (change === 'deleted') this.deletedHere(post);
  }

  /**
   * The author of a post stored here says a comment is no longer under it:
   * their server removed it (its wall's owner deleted it there), whoever
   * wrote it. Its server decides what is under its posts, so the comment
   * goes here too, as its author's deletion would take it; nothing is sent
   * on. Only by the post's author, whose post it is by the id its server
   * gave it; on a group's wall only by the group, which decides what is
   * under its posts. A Remove sent again takes the notifications the first
   * may have left. False when `remove` is not of a comment from a post of its
   * actor kept here (it may be of a member from a group).
   */
  async commentRemoved(remove: Remove): Promise<boolean> {
    if (!remove.actorId || !remove.objectId || !remove.targetId) return false;
    const { href: actor } = remove.actorId;
    const { href: target } = remove.targetId;
    const post = await this.postRuledBy(actor, target);
    if (!post || post.replyToPostId) return false;
    const comment = await this.posts.findOneBy({
      uri: remove.objectId.href,
      replyToPostId: post.id,
    });
    const deleted =
      comment &&
      (await this.db.transaction((manager) => deletePost(manager, comment)));
    if (!deleted) {
      if (comment?.deletedAt) this.deletedHere(comment);
      this.inbox.ignore(remove, 'its object is no comment here');
      return true;
    }
    this.activity.record('federation.comment_removed', {
      actorId: post.authorActorId,
      postId: post.id,
      commentId: comment.id,
    });
    // Once committed: notifications about it go (NotificationListeners).
    this.deletedHere(comment);
    return true;
  }

  /**
   * Has the pictures `note` brought copied here for the post or comment
   * `id` (RemoteWallPosts.copyPictures()). `revision` is what the write
   * that stored the note's words set, never read later: an edit since would
   * pass for the one these pictures are of.
   */
  private async queuePictures(
    id: string,
    note: RemoteNote,
    revision: number | null,
  ): Promise<void> {
    if (!note.pictured) return;
    await this.pictures.add({
      postId: id,
      revision,
      text: note.text,
      ...note.pictured,
    });
  }

  /**
   * Its author deletes a post (or a comment) stored here, named by its id:
   * a Tombstone, a Note or a bare id alike, never fetched. It goes as a
   * local one does (`deletePost()`), and what was told about it with it.
   * On a group's wall, also by the group, for what a member on another server
   * than its own wrote, someone here included.
   * A Delete of anything else (an actor, something never stored) is
   * dropped.
   */
  async deleted(_ctx: InboxContext<void>, activity: Delete): Promise<void> {
    if (!activity.actorId || !activity.objectId)
      return this.inbox.ignore(activity, 'it names no object');
    const { href: actorUri } = activity.actorId;
    const { href: uri } = activity.objectId;
    const post =
      (await this.ownPost(actorUri, uri)) ??
      (await this.postOfMember(actorUri, uri, { ofPeopleHere: true }));
    if (!post)
      return this.inbox.ignore(activity, 'its object is no post of its actor');
    const deleted = await this.db.transaction((manager) =>
      deletePost(manager, post),
    );
    if (!deleted) {
      // Deleted here before, perhaps only forgotten (a group's post for
      // members, once nobody here was one): deleted by its author now, so a
      // page of its group asked for before can't bring it back
      // (RemoteGroupsService.revive()).
      await this.posts.update(
        { id: post.id, deletedAt: Not(IsNull()) },
        { deletedAt: () => 'now()', forgottenSource: null },
      );
      return this.inbox.ignore(activity, 'its object is deleted already');
    }
    this.record('deleted', post);
    // Once committed: notifications about it go (NotificationListeners).
    this.deletedHere(post);
  }

  /**
   * Whom the edited Note is for, if it is where its Create would have had
   * to be for the stored post or comment; null when it isn't. A post still
   * replies to nothing, and shares what it shares (`sharesWhatItShared()`).
   * A comment is still under the same post. Then `'same'`: for the same
   * people (`audienceOf()`; its author is fetched for their followers
   * collection when it isn't public, and without them nothing is said:
   * null); `'friends'`: a public post now for its author's friends;
   * `'nobody'`: a post now for the people it names alone, a comment no
   * longer for its post's readers (`FederatedPosts.isForReadersOf()`). A
   * post for friends made public is where it never was: null.
   */
  private async staysInPlace(
    ctx: InboxContext<void>,
    update: Update,
    post: Post,
    note: RemoteNote,
  ): Promise<'same' | 'friends' | 'nobody' | null> {
    if (post.replyToPostId) {
      const { post: parent } = await this.repliedTo(note);
      if (!parent || parent.id !== post.replyToPostId) return null;
      return (await this.federatedPosts.isForReadersOf(
        ctx,
        parent,
        note.addressedTo,
      ))
        ? 'same'
        : 'nobody';
    }
    if (note.inReplyTo || !(await this.sharesWhatItShared(post, note)))
      return null;
    // On a group's wall, what the group wrote as itself too: still for the
    // same people there, its members or everyone (a group's posts never
    // change whom they are for).
    const wall = await this.actorRows.findOneBy({ id: post.wallActorId });
    if (wall?.type === 'group')
      return groupAudienceOf(note, wall) === post.visibility ? 'same' : null;
    // On someone else's wall: public, as all that leaves its server from
    // there, and still on that wall.
    if (post.wallActorId !== post.authorActorId)
      return post.visibility === 'public' &&
        note.audience === wall?.uri &&
        note.addressedTo.includes(PUBLIC_COLLECTION.href)
        ? 'same'
        : null;
    let audience: PostVisibility | null = 'public';
    if (!note.addressedTo.includes(PUBLIC_COLLECTION.href)) {
      const actor = await update.getActor({
        documentLoader: ctx.documentLoader,
      });
      if (!isActor(actor) || actor.id?.href !== update.actorId?.href)
        return null;
      audience = audienceOf(note, actor.followersId);
    }
    if (audience === post.visibility) return 'same';
    if (audience === null) return 'nobody';
    return post.visibility === 'public' ? 'friends' : null;
  }

  /**
   * Whether the edited Note shares what the stored post shares, as its
   * Create made it. What a share shares never changes: its Note still
   * quotes that post, or a post here that shares it (a quote of a share
   * shares what that shares, `sharedPostOf()`), whether or not it may be
   * shared still, or is there still. Or it quotes nothing, once that post
   * is gone or its author may not share it any more (`isShareableBy()`):
   * their server leaves out the quote of what it can't show, as Pletyvo
   * does (FederatedPosts.notes()); while they may share it, a share without
   * its quote is somewhere else. A post of its own still quotes nothing
   * someone here wrote that it could share (`sharedPostOf()`); one of
   * another server may have come here only since, and it keeps the line
   * that names it.
   */
  private async sharesWhatItShared(
    post: Post,
    note: RemoteNote,
  ): Promise<boolean> {
    if (!post.sharedPostId) {
      const quoted =
        note.quote && (await this.posts.findOneBy({ uri: note.quote }));
      // By who wrote the post it names, not what that shares in turn.
      return (
        !quoted ||
        !(await this.actorRows.existsBy({
          id: quoted.authorActorId,
          domain: IsNull(),
        })) ||
        !(await this.sharedPostOf(
          quoted.uri!,
          await this.actorRows.findOneByOrFail({ id: post.authorActorId }),
        ))
      );
    }
    if (!note.quote) {
      const shared = await this.posts.findOneBy({ id: post.sharedPostId });
      return (
        !shared ||
        !(await this.isShareableBy(
          shared,
          await this.actorRows.findOneByOrFail({ id: post.authorActorId }),
        ))
      );
    }
    const quoted = await this.posts.findOneBy({ uri: note.quote });
    return (
      !!quoted &&
      (quoted.id === post.sharedPostId ||
        quoted.sharedPostId === post.sharedPostId)
    );
  }

  /**
   * In the caller's transaction, an edit that makes the stored post or
   * comment for fewer people (`staysInPlace()`). A post now for its
   * author's friends is kept for them, with its new words, while one of
   * them is here, checked as it is written (`lockBefriendedHere()`: a
   * friendship that ends meanwhile then takes it with their other posts
   * for friends). Otherwise it goes (`deletePost()`), unless it was edited
   * later. What changed; null when nothing did: it was deleted meanwhile,
   * or edited later than this edit.
   */
  private async narrow(
    manager: EntityManager,
    post: Post,
    words: Pick<RemoteNote, 'text' | 'html'>,
    updated: Date | null,
    place: 'friends' | 'nobody',
  ): Promise<'updated' | 'deleted' | null> {
    if (
      place === 'friends' &&
      (await lockBefriendedHere(manager, post.authorActorId))
    ) {
      return (await this.edit(manager, post, words, updated, 'followers'))
        ? 'updated'
        : null;
    }
    if (!(await this.lockUnedited(manager, post, updated))) return null;
    return (await deletePost(manager, post)) ? 'deleted' : null;
  }

  /**
   * Writes the stored post's or comment's new words, as edited when its
   * server says (`updated`, `EDITED_AT`), and, for a post now for its
   * author's friends, `visibility`, which its comments have too. Not when
   * it is deleted, nor when it was edited later than that: an older edit
   * that comes late changes nothing. Checked in the statement that writes,
   * so two edits at once can't undo each other. Whether it changed.
   */
  private async edit(
    manager: EntityManager,
    post: Post,
    words: Pick<RemoteNote, 'text' | 'html'>,
    updated: Date | null,
    visibility?: PostVisibility,
  ): Promise<boolean> {
    const { affected } = await manager
      .createQueryBuilder()
      .update(Post)
      .set({
        contentSource: words.text,
        contentHtml: words.html,
        editedAt: () => EDITED_AT,
        ...(visibility && { visibility }),
      })
      .setParameter('updated', updated)
      .where({ id: post.id, deletedAt: IsNull() })
      .andWhere(NOT_EDITED_LATER)
      .execute();
    if (!affected) return false;
    if (visibility) {
      await manager.update(Post, { replyToPostId: post.id }, { visibility });
    }
    return true;
  }

  /**
   * In the caller's transaction: holds the stored post or comment (a
   * comment's post first, in the order deleting the post takes them), and
   * says whether it is live and not edited later than an edit dated
   * `updated` (`NOT_EDITED_LATER`).
   */
  private async lockUnedited(
    manager: EntityManager,
    post: Post,
    updated: Date | null,
  ): Promise<boolean> {
    if (
      post.replyToPostId &&
      !(await lockLivePostOrComment(manager, {
        id: post.replyToPostId,
        replyToPostId: null,
      }))
    ) {
      return false;
    }
    const held = await manager
      .createQueryBuilder(Post, 'post')
      .select('post.id')
      .where({ id: post.id, deletedAt: IsNull() })
      .andWhere(NOT_EDITED_LATER, { updated })
      .setLock('for_no_key_update')
      .getOne();
    return held !== null;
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

  /**
   * The group on whose wall the Note is, and for whom there: a group of
   * the Note's own server named in its `to` or `cc`, that people here are
   * active members of; for its members (its members collection) or for
   * everyone. Null for anything else.
   */
  private async groupWallOf(
    note: RemoteNote,
  ): Promise<{ actor: Actor; visibility: PostVisibility } | null> {
    const host = new URL(note.uri).host;
    for (const uri of note.addressedTo) {
      if (uri === PUBLIC_COLLECTION.href) continue;
      const actor = await this.actors.findRemote(uri);
      if (actor?.type !== 'group' || actor.domain !== host) continue;
      const visibility = groupAudienceOf(note, actor);
      if (!visibility) continue;
      const members = await this.db.manager.existsBy(GroupMember, {
        groupActorId: actor.id,
        status: 'active',
      });
      return members ? { actor, visibility } : null;
    }
    return null;
  }

  /**
   * Who sent the Create, fetched: a person on another server, or the group
   * on whose wall it is (`group`, its id), or null (logged). Stored
   * (`upsertRemote()`) once what they sent is taken.
   */
  private senderOf(
    ctx: InboxContext<void>,
    create: Create,
    group?: string,
  ): Promise<{ actor: ApActor; input: RemoteActorInput } | null> {
    return this.inbox.sender(create, ctx.documentLoader, group);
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
      Partial<Pick<Post, 'sharedPostId' | 'editedAt' | 'replyToCommentId'>>,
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
   * The wall of someone else on the Note's own server it was written on
   * (`audience`), when it is public and someone here follows them: their
   * friends here read it in their feeds, as those there do. Only on that
   * server, which speaks for both. Null for any other Note: then it is
   * kept on its author's wall, if someone here follows them.
   */
  private async personWallOf(note: RemoteNote): Promise<Actor | null> {
    if (
      !note.audience ||
      note.audience === note.authorUri ||
      !note.addressedTo.includes(PUBLIC_COLLECTION.href) ||
      new URL(note.audience).origin !== new URL(note.uri).origin
    )
      return null;
    const wall = await this.actors.findRemote(note.audience);
    return wall?.type === 'person' && (await this.followedHere(wall.uri))
      ? wall
      : null;
  }

  /**
   * The post a quote of `uri` by `sharer` shares: one kept here
   * (`sharedPostOf()`), or one of the sharer's own server not seen here
   * yet, read from there and kept as its server shows it, public only. Only
   * of a Pletyvo server: it tells this one of the post's edits and deletion
   * for the share alone (FederationDelivery), others wouldn't. Not from a
   * third server, for the same reason, and so that nobody has this server
   * ask another by quoting it. Null when it can't be had: the quote stays a
   * post of its own, whose words name what it quotes. Throws `QuoteLater`
   * when it may still be had.
   */
  async quotedPost(
    uri: string,
    sharer: Actor,
    budget: Budget,
  ): Promise<Post | null> {
    const kept = await this.sharedPostOf(uri, sharer);
    const at = new URL(uri);
    if (kept || at.origin !== new URL(sharer.uri).origin) return kept;
    if (await this.posts.existsBy({ uri })) return null;
    // Not known to be one: the line stays, rather than the share waiting for
    // an answer that may never come.
    if (!(await this.peers.supports(at.host, 'profiles'))) return null;
    const note = await this.publicPostAt(uri, budget);
    if (note === 'later') throw new QuoteLater();
    if (!note) return null;
    const author = await this.servers.actorOrLater(note.authorUri, budget);
    if (author === LATER) throw new QuoteLater();
    if (!author || author.domain === null) return null;
    await this.keepQuoted(note, author);
    return this.sharedPostOf(uri, sharer);
  }

  /**
   * Keeps a post read for a share of it (`quotedPost()`), and records with
   * it that it is to be read again (`checkQuoted()`).
   */
  private async keepQuoted(note: RemoteNote, author: Actor): Promise<void> {
    // It may be a share itself, as RemotePosts.created() keeps one.
    const shared = note.quote && (await this.sharedPostOf(note.quote, author));
    const group = await this.groupWallOf(note);
    const wall = group?.actor ?? (await this.personWallOf(note)) ?? author;
    const editedAt =
      note.updated && new Date(Math.min(note.updated.getTime(), Date.now()));
    // Where it was written among the rest, not when it came.
    const id = newIdAt(note.published ?? new Date());
    const stored = await this.db.transaction(async (manager) => {
      const isNew = await this.store(
        manager,
        shared && note.shareWords ? { ...note, ...note.shareWords } : note,
        {
          id,
          authorActorId: author.id,
          wallActorId: wall.id,
          visibility: 'public',
          replyToPostId: null,
          sharedPostId: shared ? shared.id : null,
          editedAt,
        },
      );
      if (isNew) await this.outbox.add(manager, quotedPostKept({ postId: id }));
      return isNew;
    });
    if (!stored) return;
    this.outbox.notify();
    if (!shared)
      await this.queuePictures(id, note, editedAt?.getTime() ?? null);
  }

  /**
   * Reads a post kept for a share (`keepQuoted()`) again, once it is stored:
   * an edit or a deletion that came between the first read and the write
   * found nothing here to change. Tried again by the outbox while its server
   * doesn't say.
   */
  @OnOutboxMessage(QUOTED_POST_TOPIC, consumer('RemotePosts'))
  async checkQuoted({ postId }: QuotedPostKept): Promise<void> {
    const post = await this.posts.findOneBy({
      id: postId,
      deletedAt: IsNull(),
    });
    if (!post?.uri) return;
    const now = await this.publicPostAt(post.uri, new Budget());
    if (now === 'later') throw new QuoteLater();
    if (!now) return this.deleteGone(post);
    // A share's words are its server's to send again, with its quote.
    if (
      post.sharedPostId ||
      !now.updated ||
      now.updated.getTime() <= (post.editedAt?.getTime() ?? 0)
    )
      return;
    const revision = await this.db.transaction(async (manager) => {
      if (!(await this.edit(manager, post, now, now.updated))) return null;
      const edited = await manager.findOneByOrFail(Post, { id: postId });
      return edited.editedAt?.getTime() ?? null;
    });
    // Not written: an Update that came since has its own.
    if (revision !== null) await this.queuePictures(postId, now, revision);
  }

  /**
   * Checks what the share `share` shares when its server shows it without
   * its quote: that post may be deleted there, and nobody told this server
   * if no one here follows its author (who does is told). Deleted here too
   * once its own server says it is gone, or for everyone no more.
   */
  async checkShared(share: Post, budget: Budget): Promise<void> {
    const shared =
      share.sharedPostId &&
      (await this.posts.findOneBy({ id: share.sharedPostId }));
    if (!shared || shared.deletedAt || !shared.uri) return;
    const author = await this.actorRows.findOneBy({ id: shared.authorActorId });
    if (!author?.domain || (await this.followedHere(author.uri))) return;
    const now = await this.publicPostAt(shared.uri, budget);
    if (now === 'later') budget.incomplete = true;
    else if (!now) await this.deleteGone(shared);
  }

  /** Deletes a post its own server doesn't have, as its Delete would. */
  private async deleteGone(post: Post): Promise<void> {
    const deleted = await this.db.transaction((manager) =>
      deletePost(manager, post),
    );
    if (!deleted) return;
    this.record('deleted', post);
    this.deletedHere(post);
  }

  /**
   * The public post at `uri` as its server shows it now, past what the
   * document cache keeps of it. Null when it is gone there or is no such
   * post; `later` when its server doesn't say (silent, busy, out of time).
   */
  private async publicPostAt(
    uri: string,
    budget: Budget,
  ): Promise<RemoteNote | null | 'later'> {
    if (budget.spent()) return 'later';
    const ctx = this.federation.context();
    const signal = AbortSignal.timeout(budget.left());
    let read: Awaited<ReturnType<typeof ctx.documentLoader>>;
    try {
      await this.federation.forgetDocument(new URL(uri));
      read = await ctx.documentLoader(uri, { signal });
    } catch (error) {
      const status =
        error instanceof FetchError ? error.response?.status : undefined;
      return status === 404 || status === 410 ? null : 'later';
    }
    const { origin } = new URL(uri);
    // Led to another server, it isn't this one's word.
    if (new URL(read.documentUrl).origin !== origin) return null;
    const object = await ApObject.fromJsonLd(read.document, {
      documentLoader: (url) => ctx.documentLoader(url, { signal }),
      contextLoader: (url) => ctx.contextLoader(url, { signal }),
    }).catch(() => (signal.aborted ? 'later' : null));
    if (object === 'later') return 'later';
    if (!(object instanceof Note)) return null;
    const note = await readRemoteNote(object, 'post');
    return note &&
      note.uri === uri &&
      !note.inReplyTo &&
      new URL(note.authorUri).origin === origin &&
      note.addressedTo.includes(PUBLIC_COLLECTION.href)
      ? note
      : null;
  }

  /**
   * The post kept here that a quote of `uri` shares, as a share made here
   * would (PostsService.share()): a post, of someone here or elsewhere,
   * that `sharer` may share (`isShareableBy()`); for a share, what it
   * shares, if they may share that. Null for anything else: the quote stays a post of its own, whose
   * words name what it quotes. Also for the posts of walls on other
   * Pletyvo servers (RemoteWallPosts), kept as their Notes are.
   */
  async sharedPostOf(uri: string, sharer: Actor): Promise<Post | null> {
    const quoted = await this.posts.findOneBy({ uri });
    if (!quoted || !(await this.isShareableBy(quoted, sharer))) return null;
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
   * The live post the Note replies to, here or stored from another server;
   * for a reply to a comment, the post that is under, and the comment
   * unless it was deleted. A comment that never came here is told by the
   * Note's `context`, which names the post.
   */
  private async repliedTo({
    inReplyTo,
    context,
  }: RemoteNote): Promise<{ post: Post | null; comment: Post | null }> {
    if (!inReplyTo) return { post: null, comment: null };
    const named =
      (await this.posts.findOneBy({ uri: inReplyTo })) ??
      (context
        ? await this.posts.findOneBy({ uri: context, replyToPostId: IsNull() })
        : null);
    const comment = named?.replyToPostId ? named : null;
    const post = comment
      ? await this.posts.findOneBy({ id: comment.replyToPostId! })
      : named;
    return {
      post: post && !post.deletedAt ? post : null,
      comment: comment && !comment.deletedAt ? comment : null,
    };
  }

  /** The stored post `uri` names, if the remote actor `actorUri` names wrote it. */
  private async ownPost(actorUri: string, uri: string): Promise<Post | null> {
    const author = await this.actors.findRemote(actorUri);
    return author && this.posts.findOneBy({ uri, authorActorId: author.id });
  }

  /**
   * The stored post `uri` names, if `actorUri` names the group on another
   * server whose wall it is on, and its author is on another server than the
   * group's: the group sends what happens to it (`createdForMember()`). One
   * of someone here only with `ofPeopleHere`: the group may delete it, but
   * its words change by their edits alone.
   */
  private async postOfMember(
    actorUri: string,
    uri: string,
    { ofPeopleHere = false } = {},
  ): Promise<Post | null> {
    const group = await this.actors.findRemote(actorUri);
    if (group?.type !== 'group') return null;
    const post = await this.posts.findOneBy({
      uri,
      wallActorId: group.id,
      replyToPostId: IsNull(),
    });
    const author =
      post && (await this.actorRows.findOneBy({ id: post.authorActorId }));
    if (!author || author.domain === group.domain) return null;
    return author.domain !== null || ofPeopleHere ? post : null;
  }

  /**
   * The stored post `uri` names, if the remote actor `actorUri` names says
   * what is under it: the group whose wall it is on, or else its author.
   */
  private async postRuledBy(
    actorUri: string,
    uri: string,
  ): Promise<Post | null> {
    const [actor, post] = await Promise.all([
      this.actors.findRemote(actorUri),
      this.posts.findOneBy({ uri }),
    ]);
    if (!actor || !post) return null;
    const wall = await this.actorRows.findOneBy({ id: post.wallActorId });
    const ruler = wall?.type === 'group' ? wall.id : post.authorActorId;
    return ruler === actor.id ? post : null;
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

  /** Says the post or the comment is deleted (`post.deleted`, `comment.deleted`). */
  private deletedHere(post: Post): void {
    this.events.emit(
      post.replyToPostId ? POST_EVENTS.commentDeleted : POST_EVENTS.deleted,
      { postId: post.id } satisfies PostEvent,
    );
  }
}

/** Who wrote a post may still be read: their server was silent or busy, or time ran out. */
export class AuthorLater extends Error {}

/** What a quote shares may still be had: its server was silent or busy, or time ran out. */
export class QuoteLater extends Error {}

/**
 * When an edit the Note dates `:updated` was made, as stored: when its
 * server says, but never before the post was written nor later than now
 * (LEAST() skips a null: now).
 */
const EDITED_AT =
  'GREATEST(created_at, LEAST(CAST(:updated AS timestamptz), now()))';

/** A post not edited later than an edit dated `:updated` (`EDITED_AT`). */
const NOT_EDITED_LATER = `(edited_at IS NULL OR edited_at <= ${EDITED_AT})`;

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
/** For whom a Note on `group`'s wall is: everyone, or its members (its members collection). */
function groupAudienceOf(
  note: RemoteNote,
  group: Actor,
): PostVisibility | null {
  if (note.addressedTo.includes(PUBLIC_COLLECTION.href)) return 'public';
  if (note.addressedTo.includes(`${group.uri}/members`)) return 'followers';
  return null;
}

/**
 * Whether a person here is an active member of the group `groupActorId`,
 * its actor row held until the caller's transaction ends (FOR SHARE), so
 * RemoteGroupMemberships.forget(), which takes it FOR UPDATE, waits.
 */
async function lockMemberHere(
  manager: EntityManager,
  groupActorId: string,
): Promise<boolean> {
  await manager.query('SELECT id FROM actors WHERE id = $1 FOR SHARE', [
    groupActorId,
  ]);
  return manager.existsBy(GroupMember, { groupActorId, status: 'active' });
}

function audienceOf(
  note: RemoteNote,
  followers: URL | null,
): PostVisibility | null {
  if (note.addressedTo.includes(PUBLIC_COLLECTION.href)) return 'public';
  if (followers && note.addressedTo.includes(followers.href))
    return 'followers';
  return null;
}
