import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { InjectRepository } from '@nestjs/typeorm';
import { type Activity, EmojiReact, Undo } from '@fedify/vocab';
import { Repository } from 'typeorm';
import { ActorsService } from '../actors/actors.service.js';
import { POST_EVENTS, type ReactionEvent } from '../posts/post.events.js';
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
import { friendsToReach } from './like-federation.js';
import { secureRecipients } from './secure-recipients.js';

/**
 * What goes to the comment's server for a change of a reaction: for one
 * given, an `EmojiReact` of the comment with the emoji as its content,
 * after an `Undo` of the one it replaces (servers such as Pleroma keep
 * several reactions a person, one per emoji, so the old one is taken back
 * there); for one taken back, an `Undo` of its `EmojiReact`. For the
 * comment's author.
 */
export function reactionActivities(
  change: 'reacted' | 'unreacted',
  {
    event,
    actorUri,
    comment,
    author,
    undoId,
  }: {
    event: Pick<ReactionEvent, 'emoji' | 'replacedUri'> & { uri: string };
    actorUri: URL;
    comment: string;
    author: URL;
    undoId: URL;
  },
): Activity[] {
  const object = new URL(comment);
  const undo = (id: string, emoji?: string) =>
    new Undo({
      id: undoId,
      actor: actorUri,
      to: author,
      object: new EmojiReact({
        id: new URL(id),
        actor: actorUri,
        object,
        ...(emoji ? { content: emoji } : {}),
      }),
    });
  if (change === 'unreacted') return [undo(event.uri, event.emoji)];
  return [
    ...(event.replacedUri ? [undo(event.replacedUri)] : []),
    new EmojiReact({
      id: new URL(event.uri),
      actor: actorUri,
      to: author,
      object,
      content: event.emoji,
    }),
  ];
}

/**
 * Tells the server of a comment written there of a local person's
 * reaction to it (PostsService), and of its change or its taking back, as
 * `reactionActivities()` makes them. Only reactions with an EmojiReact's id
 * go out: those of a local person, to a comment whose author is on another
 * server, which PostsService records in the outbox (`reactionChange()`).
 * In order per person and comment, as likes go (LikeFederation): the
 * outbox's `likeKey()`, and one ordering key per person and comment in
 * Fedify's queue. A person other servers can't see sends no reaction,
 * unless the comment, or its post, is by a friend of theirs there
 * (`friendsToReach()`), but still takes back one they gave while servers
 * could see them.
 */
@Injectable()
export class ReactionFederation {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly handOffs: FederationHandOffs,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    private readonly notices: GroupNotices,
    @InjectRepository(Post) private readonly posts: Repository<Post>,
  ) {}

  @OnOutboxMessage(POST_EVENTS.reacted, consumer('ReactionFederation'))
  reacted(event: ReactionEvent, context: OutboxHandlerContext): Promise<void> {
    return this.send(context, event, 'reacted');
  }

  @OnOutboxMessage(POST_EVENTS.unreacted, consumer('ReactionFederation'))
  unreacted(
    event: ReactionEvent,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.send(context, event, 'unreacted', { withHidden: true });
  }

  private send(
    context: OutboxHandlerContext,
    event: ReactionEvent,
    change: 'reacted' | 'unreacted',
    options: FindOptions = {},
  ): Promise<void> {
    const { uri } = event;
    if (!uri) return Promise.resolve();
    // The type only: ids and addresses would name people on other servers.
    return this.handOffs.run(
      context,
      this.logger,
      `Sending ${change === 'reacted' ? 'an EmojiReact' : 'an Undo'} activity failed`,
      (handOff) =>
        this.sendNow(handOff, context, { ...event, uri }, change, options),
    );
  }

  private async sendNow(
    handOff: HandOff,
    context: OutboxHandlerContext,
    event: ReactionEvent & { uri: string },
    change: 'reacted' | 'unreacted',
    options: FindOptions,
  ): Promise<void> {
    // Deleted there, and so here: there's nothing left to react to.
    const comment = await this.posts.findOneBy({ id: event.postId });
    if (!comment || comment.deletedAt) return;
    const author = await this.actors.findById(comment.authorActorId);
    if (!author || author.domain === null) return;
    // The group whose wall it is on tells them.
    if (await this.notices.tell(comment, author)) return;
    const reactor = await this.federated.findById(event.actorId, {
      ...options,
      friends: await friendsToReach(this.posts, comment),
    });
    if (!reactor) return;
    const [to] = secureRecipients(
      [recipientOf(author)],
      this.federation.allowInsecure,
      this.logger,
    );
    if (!to) return;
    const actorUri = handOff.ctx.getActorUri(reactor.identifier);
    const activities = reactionActivities(change, {
      event,
      actorUri,
      comment: comment.uri,
      author: new URL(author.uri),
      undoId: new URL(`#undos/${context.message.id}`, actorUri),
    });
    for (const activity of activities)
      await handOff.send({ identifier: reactor.identifier }, to, activity, {
        preferSharedInbox: true,
        orderingKey: `reaction:${actorUri.href} ${comment.uri}`,
      });
  }
}
