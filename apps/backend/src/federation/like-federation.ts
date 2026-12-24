import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { InjectRepository } from '@nestjs/typeorm';
import { type Activity, Like, Undo } from '@fedify/vocab';
import { Repository } from 'typeorm';
import { ActorsService } from '../actors/actors.service.js';
import { type LikeEvent, POST_EVENTS } from '../posts/post.events.js';
import { Actor } from '../actors/actor.entity.js';
import { Post } from '../posts/post.entity.js';
import {
  FederatedActors,
  type FindOptions,
} from './federated-actors.service.js';
import { consumer } from './federation-outbox.js';
import { FederationService } from './federation.service.js';
import { GroupNotices } from './group-notices.js';
import { FederationHandOffs, type HandOff } from './hand-offs.js';
import { recipientOf } from './friend-activities.js';
import { secureRecipients } from './secure-recipients.js';

/**
 * Tells the server of a post or comment written there that a local person
 * likes it (PostsService), with a Like, and that they took the like back,
 * with an Undo of that Like. Only likes with a Like's id go out: those of a
 * local person, of something whose author is on another server, which
 * PostsService records in the outbox with the like (`likeChange()`). Likes
 * that came from other servers have none, and are never sent back. A
 * person other servers can't see sends no Like, unless the post, or the
 * post a liked comment is under, or the comment, is by a friend of theirs
 * there (`friendsToReach()`), who counts as signed in; they still take back
 * one they gave while servers could see them: their actor keeps the keys
 * that check the Undo (FederatedActors).
 *
 * A person's likes of one post go out in the order they were given and
 * taken back: handed to Fedify one at a time (the outbox's `likeKey()`: a
 * Like can't be queued after its Undo), and in Fedify's queue with one
 * ordering key per person and post. Each Like goes with the id its like
 * was stored with, which the message carries, so an Undo always names the
 * Like it takes back; the Undo's own id is made from the message's. A
 * failure, or a try out of time, is tried again later
 * (FederationHandOffs): the like stands here either way.
 */
@Injectable()
export class LikeFederation {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly handOffs: FederationHandOffs,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    private readonly notices: GroupNotices,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
  ) {}

  @OnOutboxMessage(POST_EVENTS.liked, consumer('LikeFederation'))
  liked(event: LikeEvent, context: OutboxHandlerContext): Promise<void> {
    return this.send(context, event, 'Like', (like) => like);
  }

  @OnOutboxMessage(POST_EVENTS.unliked, consumer('LikeFederation'))
  unliked(event: LikeEvent, context: OutboxHandlerContext): Promise<void> {
    return this.send(
      context,
      event,
      'Undo',
      (like, actorUri) =>
        new Undo({
          id: new URL(`#undos/${context.message.id}`, actorUri),
          actor: actorUri,
          object: like,
        }),
      { withHidden: true },
    );
  }

  /**
   * Hands what `build` makes of the like's Like to Fedify, in the try of the
   * message `context` is of. Not from a person other servers can't see,
   * unless `withHidden`, or what they like is a friend's (`friendsToReach()`).
   */
  private send(
    context: OutboxHandlerContext,
    event: LikeEvent,
    type: string,
    build: (like: Like, actorUri: URL) => Activity,
    options: FindOptions = {},
  ): Promise<void> {
    const { uri } = event;
    if (!uri) return Promise.resolve();
    // The type only: ids and addresses would name people on other servers.
    return this.handOffs.run(
      context,
      this.logger,
      `Sending a ${type} activity failed`,
      (handOff) => this.sendNow(handOff, event, uri, build, options),
    );
  }

  private async sendNow(
    handOff: HandOff,
    event: LikeEvent,
    uri: string,
    build: (like: Like, actorUri: URL) => Activity,
    options: FindOptions,
  ): Promise<void> {
    // Deleted there, and so here: there's nothing left to like.
    const post = await this.posts.findOneBy({ id: event.postId });
    if (!post || post.deletedAt) return;
    const author = await this.actors.findById(post.authorActorId);
    if (!author || author.domain === null) return;
    // The group whose wall it is on tells them.
    if (await this.notices.tell(post, author)) return;
    const liker = await this.federated.findById(event.actorId, {
      ...options,
      friends: await friendsToReach(this.posts, post),
    });
    if (!liker) return;
    const actorUri = handOff.ctx.getActorUri(liker.identifier);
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
    await handOff.send(
      { identifier: liker.identifier },
      to,
      build(like, actorUri),
      {
        preferSharedInbox: true,
        orderingKey: `like:${actorUri.href} ${post.uri}`,
      },
    );
  }
}

/**
 * Who of what a person here likes or reacts to elsewhere counts as signed
 * in for a person who shows their profile to signed-in people only
 * (`FindOptions.friends`): the author of the post or comment, to whose
 * server it goes, and of the post a comment is under, when that is the
 * same server: it shows it to the post's readers. Never someone on yet
 * another server, which would get it.
 */
export async function friendsToReach(
  posts: Repository<Post>,
  post: Post,
): Promise<string[]> {
  const parent = post.replyToPostId
    ? await posts.findOneBy({ id: post.replyToPostId })
    : null;
  if (!parent) return [post.authorActorId];
  const actors = posts.manager.getRepository(Actor);
  const [author, parentAuthor] = await Promise.all([
    actors.findOneBy({ id: post.authorActorId }),
    actors.findOneBy({ id: parent.authorActorId }),
  ]);
  return [
    post.authorActorId,
    ...(author?.domain != null && parentAuthor?.domain === author.domain
      ? [parent.authorActorId]
      : []),
  ];
}
