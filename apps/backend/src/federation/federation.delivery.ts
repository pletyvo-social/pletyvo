import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import type { Context } from '@fedify/fedify';
import type { Activity, Recipient } from '@fedify/vocab';
import { Repository } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import {
  FollowsService,
  type RemoteFollower,
} from '../follows/follows.service.js';
import { POST_EVENTS, type PostEvent } from '../posts/post.events.js';
import { Post } from '../posts/post.entity.js';
import {
  type FederatedActor,
  FederatedActors,
} from './federated-actors.service.js';
import { FederatedPosts } from './federated-posts.service.js';
import { logFailure } from './federation-logging.js';
import { secureRecipients } from './secure-recipients.js';
import { FederationService } from './federation.service.js';

/**
 * Sends local posts to followers on other servers, through Fedify's queue
 * (retried there when a server is down). Only posts other servers may see
 * (`whereFederable`) go out:
 *
 * - new: Create from the author to their followers; on a group's wall, the
 *   group also Announces it to its followers.
 * - edited: Update, to the same followers.
 * - deleted: Delete with a Tombstone, to the same followers.
 *
 * A post for friends goes the same way to the author's friends on other
 * servers alone (`FollowsService.remoteFriends()`), as they are when the
 * delivery starts: who stops being a friend after that still gets what was
 * already handed to Fedify's queue, and nothing sent later.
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
 * What isn't for everyone goes to each recipient's own inbox, never to a
 * server's shared one (`send()`).
 *
 * A post's changes go out in the order they happened: here one at a time
 * (a Create read before a deletion can't be queued after its Delete), and in
 * Fedify's queue with the post as ordering key. A comment's changes also wait
 * for those of its post running here, and go in Fedify's queue with its
 * post's key: another server drops a reply whose post it doesn't have yet.
 */
@Injectable()
export class FederationDelivery {
  private readonly logger = new Logger('Federation');
  /** The last delivery of each post still running, for the next to wait on. */
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    private readonly federation: FederationService,
    private readonly posts: FederatedPosts,
    private readonly actors: FederatedActors,
    private readonly follows: FollowsService,
    @InjectRepository(Post) private readonly postRows: Repository<Post>,
    @InjectRepository(Actor) private readonly actorRows: Repository<Actor>,
  ) {}

  @OnEvent(POST_EVENTS.created)
  created({ postId }: PostEvent): Promise<void> {
    return this.inTurn(postId, 'created');
  }

  @OnEvent(POST_EVENTS.edited)
  edited({ postId }: PostEvent): Promise<void> {
    return this.inTurn(postId, 'edited');
  }

  @OnEvent(POST_EVENTS.deleted)
  deleted({ postId }: PostEvent): Promise<void> {
    return this.inTurn(postId, 'deleted');
  }

  @OnEvent(POST_EVENTS.commented)
  commented({ postId }: PostEvent): Promise<void> {
    return this.inTurn(postId, 'created');
  }

  @OnEvent(POST_EVENTS.commentEdited)
  commentEdited({ postId }: PostEvent): Promise<void> {
    return this.inTurn(postId, 'edited');
  }

  @OnEvent(POST_EVENTS.commentDeleted)
  commentDeleted({ postId }: PostEvent): Promise<void> {
    return this.inTurn(postId, 'deleted');
  }

  /** Delivers after the post's earlier changes (`deliver` never rejects). */
  private inTurn(
    postId: string,
    change: 'created' | 'edited' | 'deleted',
  ): Promise<void> {
    const delivery = (this.running.get(postId) ?? Promise.resolve()).then(() =>
      this.deliver(postId, change),
    );
    this.running.set(postId, delivery);
    void delivery.then(() => {
      if (this.running.get(postId) === delivery) this.running.delete(postId);
    });
    return delivery;
  }

  private async deliver(
    postId: string,
    change: 'created' | 'edited' | 'deleted',
  ): Promise<void> {
    try {
      // A deletion ends what other servers had: it goes even once its
      // author hid their profile from them.
      const ending = change === 'deleted';
      const post = await this.posts.find(postId, { withHiddenAuthor: ending });
      if (!post || ending !== (post.deletedAt !== null)) return;
      const author = await this.actors.findById(post.authorActorId, {
        withHidden: ending,
      });
      if (!author) return;
      if (post.replyToPostId) {
        await this.deliverComment(post, post.replyToPostId, author, change);
        return;
      }
      const group = await this.groupOf(post);
      const ctx = this.federation.context();
      // A post for friends (on its author's own wall, so in no group) goes
      // to their friends alone, not to whoever only follows them.
      const authorFollowers =
        post.visibility === 'public'
          ? await this.follows.remoteFollowers([author.actor.id])
          : await this.follows.remoteFriends(author.actor.id);
      const groupFollowers = group
        ? await this.follows.remoteFollowers([group.actor.id])
        : [];

      const [note] = await this.posts.notes(ctx, [post]);
      if (change === 'deleted') {
        await this.send(
          ctx,
          post,
          author,
          [...authorFollowers, ...groupFollowers],
          this.posts.delete(post, note),
        );
        return;
      }
      if (change === 'edited') {
        await this.send(
          ctx,
          post,
          author,
          [...authorFollowers, ...groupFollowers],
          this.posts.update(post, note),
        );
        return;
      }
      await this.send(
        ctx,
        post,
        author,
        authorFollowers,
        this.posts.create(post, note),
      );
      if (group) {
        await this.send(
          ctx,
          post,
          group,
          groupFollowers,
          this.posts.announce(ctx, group, post, note),
        );
      }
    } catch (error) {
      // Delivery never fails the request that changed the post.
      logFailure(this.logger, `Delivering post ${postId} failed`, error);
    }
  }

  /** A local comment, from its author, to the servers that have its post. */
  private async deliverComment(
    comment: Post,
    postId: string,
    author: FederatedActor,
    change: 'created' | 'edited' | 'deleted',
  ): Promise<void> {
    const post = await this.postRows.findOneBy({ id: postId });
    if (!post) return;
    // Queued behind what its post is still having delivered here.
    await this.running.get(post.id);
    const ctx = this.federation.context();
    const servers = await this.serversOf(post);
    const [note] = await this.posts.notes(ctx, [comment]);
    await this.send(
      ctx,
      comment,
      author,
      servers,
      change === 'deleted'
        ? this.posts.delete(comment, note)
        : change === 'edited'
          ? this.posts.update(comment, note)
          : this.posts.create(comment, note),
      post.uri,
    );
  }

  /**
   * Whom to send what is said under a post, for the servers that have it:
   * its author, when the post is from another server; else the remote
   * followers it went to, its author's and its group's, or its author's
   * friends, for a post for friends.
   */
  private async serversOf(post: Post): Promise<RemoteFollower[]> {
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
    if (post.visibility !== 'public')
      return this.follows.remoteFriends(author.id);
    const group = await this.groupOf(post);
    return this.follows.remoteFollowers([
      author.id,
      ...(group ? [group.actor.id] : []),
    ]);
  }

  /** The group whose wall the post is on, if it is one's. */
  private async groupOf(post: Post): Promise<FederatedActor | null> {
    if (post.wallActorId === post.authorActorId) return null;
    const wall = await this.actors.findById(post.wallActorId);
    return wall?.actor.type === 'group' ? wall : null;
  }

  private async send(
    ctx: Context<void>,
    post: Post,
    sender: FederatedActor,
    recipients: RemoteFollower[],
    activity: Activity,
    orderingKey = post.uri,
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
    await ctx.sendActivity({ identifier: sender.identifier }, to, activity, {
      preferSharedInbox: post.visibility === 'public',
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
