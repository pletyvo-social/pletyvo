import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { type Activity, Like, Undo } from '@fedify/vocab';
import { Repository } from 'typeorm';
import { ActorsService } from '../actors/actors.service.js';
import { newId } from '../common/ids.js';
import { type LikeEvent, POST_EVENTS } from '../posts/post.events.js';
import { Post } from '../posts/post.entity.js';
import {
  FederatedActors,
  type FindOptions,
} from './federated-actors.service.js';
import { logFailure } from './federation-logging.js';
import { FederationService } from './federation.service.js';
import { recipientOf } from './friend-activities.js';
import { secureRecipients } from './secure-recipients.js';

/**
 * Tells the server of a post or comment written there that a local person
 * likes it (PostsService), with a Like, and that they took the like back,
 * with an Undo of that Like. Only likes with a Like's id go out: those of a
 * local person, of something whose author is on another server. Likes
 * that came from other servers have none, and are never sent back. A
 * person other servers can't see sends no Like, but still takes back one
 * they gave while servers could see them: their actor keeps the keys that
 * check the Undo (FederatedActors).
 *
 * A person's likes of one post go out in the order they were given and
 * taken back: here one at a time (a Like can't be queued after its Undo),
 * and in Fedify's queue with one ordering key per person and post. Each
 * Like goes with the id its like was stored with, which the event carries,
 * so an Undo always names the Like it takes back. A failure is logged,
 * never thrown: the like stands here either way.
 */
@Injectable()
export class LikeFederation {
  private readonly logger = new Logger('Federation');
  /** The last sending of each person's likes of a post still running. */
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    private readonly federation: FederationService,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
  ) {}

  @OnEvent(POST_EVENTS.liked)
  liked(event: LikeEvent): Promise<void> {
    return this.send(event, 'Like', (like) => like);
  }

  @OnEvent(POST_EVENTS.unliked)
  unliked(event: LikeEvent): Promise<void> {
    return this.send(
      event,
      'Undo',
      (like, actorUri) =>
        new Undo({
          id: new URL(`#undos/${newId()}`, actorUri),
          actor: actorUri,
          object: like,
        }),
      { withHidden: true },
    );
  }

  /**
   * Sends what `build` makes of the like's Like, after the pair's earlier
   * ones. Not from a person other servers can't see, unless `withHidden`.
   */
  private send(
    event: LikeEvent,
    type: string,
    build: (like: Like, actorUri: URL) => Activity,
    options: FindOptions = {},
  ): Promise<void> {
    const { uri } = event;
    if (!uri) return Promise.resolve();
    const key = `${event.actorId} ${event.postId}`;
    const sending = (this.running.get(key) ?? Promise.resolve()).then(() =>
      this.sendNow(event, uri, type, build, options),
    );
    this.running.set(key, sending);
    void sending.then(() => {
      if (this.running.get(key) === sending) this.running.delete(key);
    });
    return sending;
  }

  private async sendNow(
    event: LikeEvent,
    uri: string,
    type: string,
    build: (like: Like, actorUri: URL) => Activity,
    options: FindOptions,
  ): Promise<void> {
    try {
      const liker = await this.federated.findById(event.actorId, options);
      if (!liker) return;
      // Deleted there, and so here: there's nothing left to like.
      const post = await this.posts.findOneBy({ id: event.postId });
      if (!post || post.deletedAt) return;
      const author = await this.actors.findById(post.authorActorId);
      if (!author || author.domain === null) return;
      const ctx = this.federation.context();
      const actorUri = ctx.getActorUri(liker.identifier);
      const like = new Like({
        id: new URL(uri),
        actor: actorUri,
        object: new URL(post.uri),
      });
      const [to] = secureRecipients(
        [recipientOf(author)],
        this.federation.allowInsecure,
        this.logger,
      );
      if (!to) return;
      await ctx.sendActivity(
        { identifier: liker.identifier },
        to,
        build(like, actorUri),
        {
          preferSharedInbox: true,
          orderingKey: `like:${actorUri.href} ${post.uri}`,
        },
      );
    } catch (error) {
      // The type only: ids and addresses would name people on other servers.
      logFailure(this.logger, `Sending a ${type} activity failed`, error);
    }
  }
}
