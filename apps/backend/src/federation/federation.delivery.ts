import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { InjectRepository } from '@nestjs/typeorm';
import {
  type Activity,
  type Note,
  type Recipient,
  Remove,
} from '@fedify/vocab';
import { Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import {
  FollowsService,
  type RemoteFollower,
} from '../follows/follows.service.js';
import type { PostVisibility } from '../posts/post-options.js';
import type { PostEvent } from '../posts/post.events.js';
import { Post } from '../posts/post.entity.js';
import {
  type FederatedActor,
  FederatedActors,
} from './federated-actors.service.js';
import {
  FederatedPosts,
  ReadersGoneError,
  visibilityElsewhere,
} from './federated-posts.service.js';
import { consumer, POST_TOPICS } from './federation-outbox.js';
import { secureRecipients } from './secure-recipients.js';
import { FederationService } from './federation.service.js';
import { FederationHandOffs, type HandOff } from './hand-offs.js';

/**
 * Sends local posts to followers on other servers, through Fedify's queue
 * (retried there when a server is down), as PostsService records each
 * change in the outbox (`postChange()`), with the change. Only posts other
 * servers may see (`whereFederable`) go out:
 *
 * - new: Create from the author to their followers, and on someone else's
 *   wall to that person's too; on a group's wall, the group also Announces
 *   it to its followers.
 * - edited: Update, to the same followers, and to those of the people here
 *   who shared it: their servers show it in the share.
 * - deleted: Delete with a Tombstone, to the same.
 *
 * A post for friends goes the same way to the author's friends on other
 * servers alone (`FollowsService.remoteFriends()`), as they are when the
 * delivery starts: who stops being a friend after that still gets what was
 * already handed to Fedify's queue, and nothing sent later. So does a
 * public post of an author who shows their profile to signed-in people
 * only (`visibilityElsewhere()`): their friends there count as signed in.
 * Its deletion goes to all their followers, who may have had it before.
 *
 * An author who hid their profile from other servers since sends nothing
 * new nor edited, but still their Deletes (`whereFederable`'s
 * `withHiddenAuthor`): what those servers had of them goes there too, and
 * their actor keeps the keys that check it (FederatedActors).
 *
 * Local comments go the same way, from their author, to the servers that
 * have their post: its own server, for a post from another server; for one
 * of ours, those of the remote followers of its author, and of its group,
 * or of its author's friends, for a post for friends. (A post's deletion
 * takes its comments with it there: they aren't deleted one by one.)
 *
 * A post someone on another server wrote in a group here goes from the
 * group to the servers of its members (`deliverForMember()`).
 *
 * What isn't for everyone goes to each recipient's own inbox, never to a
 * server's shared one (`send()`).
 *
 * A post's changes go out in the order they were committed: handed to
 * Fedify one at a time, with its comments' (the outbox's `postKey()`: a
 * Create read before a deletion can't be queued after its Delete), and in
 * Fedify's queue with the post as ordering key. A comment's changes go in
 * Fedify's queue with its post's key too: another server drops a reply
 * whose post it doesn't have yet. A failure, or a try out of time, is
 * tried again later (FederationHandOffs, which keeps a try out of time
 * from sending anything after what follows it).
 */
@Injectable()
export class FederationDelivery {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly handOffs: FederationHandOffs,
    private readonly posts: FederatedPosts,
    private readonly actors: FederatedActors,
    private readonly follows: FollowsService,
    @InjectRepository(Post) private readonly postRows: Repository<Post>,
    @InjectRepository(Actor) private readonly actorRows: Repository<Actor>,
  ) {}

  @OnOutboxMessage(POST_TOPICS.post.created, consumer('FederationDelivery'))
  created({ postId }: PostEvent, context: OutboxHandlerContext): Promise<void> {
    return this.deliver(context, postId, 'created');
  }

  @OnOutboxMessage(POST_TOPICS.post.edited, consumer('FederationDelivery'))
  edited(
    { postId, stickerRemoved }: PostEvent & { stickerRemoved?: boolean },
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.deliver(context, postId, 'edited', stickerRemoved);
  }

  @OnOutboxMessage(POST_TOPICS.post.deleted, consumer('FederationDelivery'))
  deleted({ postId }: PostEvent, context: OutboxHandlerContext): Promise<void> {
    return this.deliver(context, postId, 'deleted');
  }

  @OnOutboxMessage(POST_TOPICS.comment.created, consumer('FederationDelivery'))
  commented(
    { postId }: PostEvent,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.deliver(context, postId, 'created');
  }

  @OnOutboxMessage(POST_TOPICS.comment.edited, consumer('FederationDelivery'))
  commentEdited(
    { postId, stickerRemoved }: PostEvent & { stickerRemoved?: boolean },
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.deliver(context, postId, 'edited', stickerRemoved);
  }

  @OnOutboxMessage(POST_TOPICS.comment.deleted, consumer('FederationDelivery'))
  commentDeleted(
    { postId }: PostEvent,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.deliver(context, postId, 'deleted');
  }

  private deliver(
    context: OutboxHandlerContext,
    postId: string,
    change: 'created' | 'edited' | 'deleted',
    stickerRemoved = false,
  ): Promise<void> {
    return this.handOffs.run(
      context,
      this.logger,
      `Delivering post ${postId} failed`,
      (handOff) => this.deliverNow(handOff, postId, change, stickerRemoved),
    );
  }

  private async deliverNow(
    handOff: HandOff,
    postId: string,
    change: 'created' | 'edited' | 'deleted',
    stickerRemoved: boolean,
  ): Promise<void> {
    // A deletion ends what other servers had: it goes even once its
    // author hid their profile from them.
    const ending = change === 'deleted';
    if (await this.deliverForMember(handOff, postId, change)) return;
    let post = await this.posts.find(postId, {
      withHiddenAuthor: ending,
      groupMembers: true,
    });
    // Withdraw the old copy without publishing a hidden author's current text.
    if (!post && stickerRemoved) {
      post = await this.posts.find(postId, {
        withHiddenAuthor: true,
        groupMembers: true,
      });
      change = 'deleted';
    }
    if (!post && ending) return this.deliverRemoval(handOff, postId);
    if (!post || ending !== (post.deletedAt !== null)) return;
    // Hidden from other servers or not: `find()` (whereFederable) says
    // whether, and to whom, it goes.
    const author = await this.actors.findById(post.authorActorId, {
      withHidden: true,
    });
    // `find()` finds a deleted comment of someone on another server too.
    if (!author) {
      if (ending) await this.deliverRemoval(handOff, postId);
      return;
    }
    if (post.replyToPostId) {
      await this.deliverComment(
        handOff,
        post,
        post.replyToPostId,
        author,
        change,
      );
      return;
    }
    const group = await this.groupOf(post);
    const { ctx, signal } = handOff;
    // Whatever is on a group's wall goes to the servers of its members on
    // other servers too; a post for its members, to them alone.
    const memberServers = await this.follows.remoteMembers(post.wallActorId);
    const forMembers =
      post.visibility === 'followers' &&
      (await this.actorRows.existsBy({ id: post.wallActorId, type: 'group' }));
    const elsewhere = visibilityElsewhere(post, author.hidden);
    // A post for friends (on its author's own wall, so in no group) goes
    // to their friends alone, not to whoever only follows them; the
    // deletion of a public one, to whoever may have had it.
    const authorFollowers = forMembers
      ? []
      : post.visibility === 'public' &&
          (elsewhere === 'public' || change === 'deleted')
        ? await this.follows.remoteFollowers([author.actor.id])
        : await this.follows.remoteFriends(author.actor.id);
    const forEveryone = elsewhere === 'public';
    // On someone else's wall, always public: their friends elsewhere read
    // it in their feeds, as those here do.
    const wallFollowers =
      !group && post.wallActorId !== post.authorActorId && !forMembers
        ? await this.follows.remoteFollowers([post.wallActorId])
        : [];
    // An edit or a deletion of a public post, also to who has it in a share.
    const sharers =
      change !== 'created' && post.visibility === 'public'
        ? await this.sharersOf(post.id)
        : [];
    const sharersFollowers = sharers.length
      ? await this.follows.remoteFollowers(sharers)
      : [];
    const groupFollowers =
      group && !forMembers
        ? await this.follows.remoteFollowers([group.actor.id])
        : [];

    // Addressed as it is sent: by whether its author hid their profile
    // when read above.
    const [note] = await this.posts.notes(ctx, [post], {
      signal,
      hidden: new Set(author.hidden ? [author.actor.id] : []),
    });
    const everyone = [
      ...authorFollowers,
      ...wallFollowers,
      ...groupFollowers,
      ...memberServers,
      // Not an edit now for its hidden author's friends alone.
      ...(forEveryone || change === 'deleted' ? sharersFollowers : []),
    ];
    if (change === 'deleted') {
      await this.send(
        handOff,
        post,
        author,
        everyone,
        this.posts.delete(post, note),
        { forEveryone },
      );
      return;
    }
    if (change === 'edited') {
      await this.send(
        handOff,
        post,
        author,
        everyone,
        this.posts.update(post, note),
        { forEveryone },
      );
      // A sticker taken down: who followed its hidden author from before
      // and isn't their friend, or follows who shared the post, may still have the post as it was, to
      // withdraw (they get no edits). Not on a server the Update went to:
      // a Delete ends its one copy there, for the friend too, and the
      // Update keeps it for friends alone.
      if (stickerRemoved && elsewhere !== post.visibility) {
        const updated = new Set(authorFollowers.map((f) => serverOf(f)));
        const others = [
          ...(await this.follows.remoteFollowers([author.actor.id])),
          ...sharersFollowers,
        ].filter((follower) => !updated.has(serverOf(follower)));
        await this.send(
          handOff,
          post,
          author,
          others,
          this.posts.delete(post, note),
          { forEveryone },
        );
      }
      return;
    }
    await this.send(
      handOff,
      post,
      author,
      [...authorFollowers, ...wallFollowers, ...memberServers],
      this.posts.create(post, note),
      { forEveryone },
    );
    if (group && !forMembers) {
      await this.send(
        handOff,
        post,
        group,
        groupFollowers,
        this.posts.announce(ctx, group, post, note),
        { forEveryone },
      );
    }
  }

  /**
   * A post someone on another server wrote on the wall of a group here
   * (GroupMembersApiService): this server has no key of theirs, so it goes
   * from the group, which says who wrote it, to the servers of its members
   * on other servers. Theirs too: a moderator here may have deleted it.
   * Never to the group's followers: other fediverse servers take a post
   * only from its author's own. False for any other post.
   */
  private async deliverForMember(
    handOff: HandOff,
    postId: string,
    change: 'created' | 'edited' | 'deleted',
  ): Promise<boolean> {
    const post = await this.postRows.findOneBy({ id: postId });
    if (!post || post.replyToPostId || post.authorActorId === post.wallActorId)
      return false;
    const author = await this.actorRows.findOneBy({ id: post.authorActorId });
    if (!author || author.domain === null) return false;
    const group = await this.groupOf(post);
    if (!group || group.actor.domain !== null) return false;
    if (
      post.visibility === 'wall_only' ||
      (change === 'deleted') !== (post.deletedAt !== null)
    )
      return true;
    const servers = await this.follows.remoteMembers(group.actor.id);
    // Its author's server has it even once they are no member.
    if (
      change === 'deleted' &&
      !servers.some((server) => server.uri === author.uri)
    )
      servers.push({
        uri: author.uri,
        inboxUrl: author.inboxUrl,
        sharedInboxUrl: author.sharedInboxUrl,
      });
    if (servers.length === 0) return true;
    const { ctx, signal } = handOff;
    const [note] = await this.posts.notes(ctx, [post], {
      signal,
      hidden: new Set(),
    });
    const sender = ctx.getActorUri(group.identifier);
    await this.send(
      handOff,
      post,
      group,
      servers,
      change === 'deleted'
        ? this.posts.delete(post, note, sender)
        : change === 'edited'
          ? this.posts.update(post, note, sender)
          : this.posts.create(post, note, sender),
      { forEveryone: post.visibility === 'public' },
    );
    return true;
  }

  /**
   * A comment of someone on another server, deleted here from a post on a
   * wall here: their server keeps it, with what its author was told of it,
   * so it is told with a Remove of the comment from the post, to its
   * author's own inbox. By the post's author, whoever deleted it, or on a
   * group's wall by the group: that server takes it from nobody else
   * (RemotePosts.commentRemoved()).
   * Only a deletion made here is recorded in the outbox, never the one its
   * author's server sent.
   */
  private async deliverRemoval(
    handOff: HandOff,
    commentId: string,
  ): Promise<void> {
    const comment = await this.postRows.findOneBy({ id: commentId });
    if (!comment?.deletedAt || !comment.replyToPostId) return;
    const [commenter, post] = await Promise.all([
      this.actorRows.findOneBy({ id: comment.authorActorId }),
      this.postRows.findOneBy({ id: comment.replyToPostId }),
    ]);
    if (!commenter || commenter.domain === null || !post) return;
    const wall = await this.actorRows.findOneBy({ id: post.wallActorId });
    if (!wall || wall.domain !== null) return;
    // Hidden from other servers since or not, as for a deletion.
    const remover = await this.actors.findById(
      wall.type === 'group' ? wall.id : post.authorActorId,
      { withHidden: true },
    );
    if (!remover) return;
    await this.send(
      handOff,
      comment,
      remover,
      [
        {
          uri: commenter.uri,
          inboxUrl: commenter.inboxUrl,
          sharedInboxUrl: commenter.sharedInboxUrl,
        },
      ],
      new Remove({
        id: new URL(`#removes/${comment.id}`, post.uri),
        actor: handOff.ctx.getActorUri(remover.identifier),
        to: new URL(commenter.uri),
        object: new URL(comment.uri),
        target: new URL(post.uri),
      }),
      { forEveryone: false, orderingKey: post.uri },
    );
  }

  /** A local comment, from its author, to the servers that have its post. */
  private async deliverComment(
    handOff: HandOff,
    comment: Post,
    postId: string,
    author: FederatedActor,
    change: 'created' | 'edited' | 'deleted',
  ): Promise<void> {
    const post = await this.postRows.findOneBy({ id: postId });
    if (!post) return;
    // Read once, for whom it goes to and whom it is addressed to alike.
    const hidden = await this.posts.hiddenAmong([
      post.authorActorId,
      comment.authorActorId,
    ]);
    const elsewhere = visibilityElsewhere(post, hidden.has(post.authorActorId));
    // The deletion of one under a public post, to whoever may have had it.
    const reached = change === 'deleted' ? post.visibility : elsewhere;
    const servers = await this.serversOf(post, reached);
    if (reached === 'public')
      servers.push(...(await this.answeredElsewhere(comment)));
    let note: Note;
    try {
      [note] = await this.posts.notes(handOff.ctx, [comment], {
        signal: handOff.signal,
        hidden,
      });
    } catch (error) {
      // Whom it is for can't be told, and won't be: nothing to send, and
      // no use trying again. A failed fetch is thrown, to be retried.
      if (!(error instanceof ReadersGoneError)) throw error;
      this.logger.warn(
        `Comment ${comment.id} is not sent: ${post.uri}'s author names no readers`,
      );
      return;
    }
    await this.send(
      handOff,
      comment,
      author,
      servers,
      change === 'deleted'
        ? this.posts.delete(comment, note)
        : change === 'edited'
          ? this.posts.update(comment, note)
          : this.posts.create(comment, note),
      { forEveryone: elsewhere === 'public', orderingKey: post.uri },
    );
  }

  /** Who wrote the comment this one answers, on another server: it tells them. */
  private async answeredElsewhere(comment: Post): Promise<RemoteFollower[]> {
    if (!comment.replyToCommentId) return [];
    const answered = await this.postRows.findOneBy({
      id: comment.replyToCommentId,
    });
    const author =
      answered &&
      (await this.actorRows.findOneBy({ id: answered.authorActorId }));
    return author && author.domain !== null
      ? [
          {
            uri: author.uri,
            inboxUrl: author.inboxUrl,
            sharedInboxUrl: author.sharedInboxUrl,
          },
        ]
      : [];
  }

  /**
   * Whom to send what is said under a post, for the servers that have it:
   * its author, when the post is from another server; else the remote
   * followers it went to, its author's and its wall's owner's, or its author's
   * friends, for a post for friends there (`elsewhere`).
   */
  private async serversOf(
    post: Post,
    elsewhere: PostVisibility,
  ): Promise<RemoteFollower[]> {
    const author = await this.actorRows.findOneBy({ id: post.authorActorId });
    if (!author) return [];
    if (author.domain !== null) {
      return [
        {
          uri: author.uri,
          inboxUrl: author.inboxUrl,
          sharedInboxUrl: author.sharedInboxUrl,
        },
      ];
    }
    if (elsewhere !== 'public') return this.follows.remoteFriends(author.id);
    // Its wall's owner's too, a person or a group.
    return this.follows.remoteFollowers([
      ...new Set([author.id, post.wallActorId]),
    ]);
  }

  /**
   * Who here shared the post, those who deleted the share since too: other
   * servers keep the post they read for it.
   */
  private async sharersOf(postId: string): Promise<string[]> {
    const shares = await this.postRows.find({
      select: { id: true, authorActorId: true },
      where: { sharedPostId: postId },
    });
    return [...new Set(shares.map((share) => share.authorActorId))];
  }

  /**
   * The group whose wall the post is on, if it is one's and isn't its
   * author: what the group wrote itself goes once, as its own Create to its
   * followers, with no Announce of it.
   */
  private async groupOf(post: Post): Promise<FederatedActor | null> {
    if (post.wallActorId === post.authorActorId) return null;
    const wall = await this.actors.findById(post.wallActorId);
    return wall?.actor.type === 'group' ? wall : null;
  }

  /**
   * `forEveryone`: whether it is public where other servers have it, so it
   * may go to a server's shared inbox.
   */
  private async send(
    handOff: HandOff,
    post: Post,
    sender: FederatedActor,
    recipients: RemoteFollower[],
    activity: Activity,
    {
      forEveryone,
      orderingKey = post.uri,
    }: { forEveryone: boolean; orderingKey?: string },
  ): Promise<void> {
    if (recipients.length === 0) return;
    // For everyone: one delivery per server that has a shared inbox, not
    // one per follower. Otherwise to each recipient's own inbox, which
    // tells their server whom it was sent to: a shared inbox is for what
    // a server may give any of its people who follow the sender.
    const to = secureRecipients(
      unique(recipients).map(toRecipient),
      this.federation.allowInsecure,
      this.logger,
    );
    if (to.length === 0) return;
    await handOff.send({ identifier: sender.identifier }, to, activity, {
      preferSharedInbox: forEveryone,
      orderingKey,
    });
  }
}

function unique(followers: RemoteFollower[]): RemoteFollower[] {
  return [...new Map(followers.map((f) => [f.uri, f])).values()];
}

function toRecipient(follower: RemoteFollower): Recipient {
  return {
    id: new URL(follower.uri),
    inboxId: new URL(follower.inboxUrl),
    endpoints: {
      sharedInbox: follower.sharedInboxUrl
        ? new URL(follower.sharedInboxUrl)
        : null,
    },
  };
}

/**
 * The server a remote follower's activities are taken by: the origin of
 * their inbox.
 */
function serverOf(follower: RemoteFollower): string {
  return new URL(follower.inboxUrl).origin;
}
