import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { Context } from '@fedify/fedify';
import type { Activity, Recipient } from '@fedify/vocab';
import {
  FollowsService,
  type RemoteFollower,
} from '../follows/follows.service.js';
import { POST_EVENTS, type PostEvent } from '../posts/post.events.js';
import type { Post } from '../posts/post.entity.js';
import {
  type FederatedActor,
  FederatedActors,
} from './federated-actors.service.js';
import { FederatedPosts } from './federated-posts.service.js';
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
 * A post's changes go out in the order they happened: here one at a time
 * (a Create read before a deletion can't be queued after its Delete), and in
 * Fedify's queue with the post as ordering key.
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
      const post = await this.posts.find(postId);
      if (!post || (change === 'deleted') !== (post.deletedAt !== null)) return;
      const author = await this.actors.findById(post.authorActorId);
      if (!author) return;
      const group = await this.groupOf(post);
      const ctx = this.federation.context();
      const authorFollowers = await this.follows.remoteFollowers([
        author.actor.id,
      ]);
      const groupFollowers = group
        ? await this.follows.remoteFollowers([group.actor.id])
        : [];

      if (change === 'deleted') {
        await this.send(
          ctx,
          post,
          author,
          [...authorFollowers, ...groupFollowers],
          this.posts.delete(ctx, post, author),
        );
        return;
      }
      const [note] = await this.posts.notes(ctx, [post]);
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
      this.logger.error(
        `Delivering post ${postId} failed`,
        error instanceof Error ? error.stack : undefined,
      );
    }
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
    followers: RemoteFollower[],
    activity: Activity,
  ): Promise<void> {
    if (followers.length === 0) return;
    // One delivery per server that has a shared inbox, not one per follower.
    await ctx.sendActivity(
      { identifier: sender.identifier },
      unique(followers).map(toRecipient),
      activity,
      { preferSharedInbox: true, orderingKey: post.uri },
    );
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
