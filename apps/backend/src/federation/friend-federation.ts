import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import { type Activity, Follow as FollowActivity } from '@fedify/vocab';
import { DataSource } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { Follow } from '../follows/follow.entity.js';
import { FollowsService } from '../follows/follows.service.js';
import {
  FRIEND_EVENTS,
  type FriendAcceptedEvent,
  type FriendEvent,
  type FriendRemovedEvent,
} from '../friends/friend.events.js';
import { renderPlainText } from '../posts/render-post.js';
import {
  FederatedActors,
  type FindOptions,
} from './federated-actors.service.js';
import { consumer } from './federation-outbox.js';
import { FederationService } from './federation.service.js';
import { FederationHandOffs } from './hand-offs.js';
import {
  acceptOf,
  recipientOf,
  rejectOf,
  sendFriendActivity,
  undoOf,
} from './friend-activities.js';

/** The remote person, and the local one's ActivityPub id. */
interface Sides {
  remote: Actor;
  actorUri: URL;
}

/**
 * Tells a person on another server what a local person did about their
 * friendship (FriendsService): asked them, accepted, turned down or took
 * back a request, or ended the friendship. Only a local person's own change
 * goes out: FriendsService records it in the outbox, with the change, as
 * the friend event it emits (`friendChange()`); what came from another
 * server records nothing for this, and is never sent back. A person other
 * servers can't see asks and accepts nothing there (FriendsService
 * refuses), but still ends what they started while servers could: a
 * request taken back or turned down, a friendship ended. Their actor keeps
 * the keys that check it (FederatedActors).
 *
 * Activities between two people are handed to Fedify in the order their
 * changes were committed: one at a time per pair, with what
 * FollowActivities sends back for what came from the other server (the
 * outbox's `pairKey()`: a request read before it was withdrawn can't be
 * queued after its Undo), and in Fedify's queue with one ordering key per
 * pair. What is read when its turn comes is sent only while it is still
 * what the change made. A failure, or a try out of time, is tried again
 * later (FederationHandOffs, one activity after the other, none once the
 * try is out of time): the Accept, Reject or Undo it sends keeps its id,
 * made from the message's.
 */
@Injectable()
export class FriendFederation {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    private readonly follows: FollowsService,
    private readonly handOffs: FederationHandOffs,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  /**
   * A local person asked a remote one: their Follow, with the message, while
   * the follow it made stands, found by the Follow's id. Their Follow may
   * have crossed it and made them friends (FollowsService.befriend() writes
   * the rows anew): the person's Follow is still what makes the follow
   * there.
   */
  @OnOutboxMessage(FRIEND_EVENTS.requested, consumer('FriendFederation'))
  requested(event: FriendEvent, context: OutboxHandlerContext): Promise<void> {
    return this.send(
      context,
      event.fromActorId,
      event.toActorId,
      async ({ remote, actorUri }) => {
        const uri = event.followUri;
        if (!uri) return [];
        const row = await this.db.getRepository(Follow).findOneBy({
          followerActorId: event.fromActorId,
          followedActorId: event.toActorId,
          uri,
        });
        // Withdrawn or turned down meanwhile: whatever ended it says so.
        // Asked again since: that request sends its own.
        if (!row) return [];
        return [
          new FollowActivity({
            id: new URL(uri),
            actor: actorUri,
            object: new URL(remote.uri),
            content: row.message ? renderPlainText(row.message) : null,
          }),
        ];
      },
    );
  }

  /**
   * A local person accepted a remote one's request (or asked someone who
   * had asked them): an Accept of their Follow, then the person's own
   * Follow, which makes the follow back there. Only for the friendship
   * this accept made: its two follows, by their Follows' ids.
   */
  @OnOutboxMessage(FRIEND_EVENTS.accepted, consumer('FriendFederation'))
  accepted(
    event: FriendAcceptedEvent,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.send(
      context,
      event.toActorId,
      event.fromActorId,
      async ({ remote, actorUri }) => {
        const { mine, theirs } = await this.follows.between(
          this.db.manager,
          event.toActorId,
          event.fromActorId,
        );
        // Ended meanwhile: whatever ended it says so. Made again since: that
        // accept sends its own.
        if (
          mine?.status !== 'accepted' ||
          !mine.uri ||
          mine.uri !== event.followBackUri ||
          theirs?.status !== 'accepted' ||
          !theirs.uri ||
          theirs.uri !== event.followUri
        )
          return [];
        return [
          acceptOf(actorUri, remote.uri, theirs.uri, context.message.id),
          new FollowActivity({
            id: new URL(mine.uri),
            actor: actorUri,
            object: new URL(remote.uri),
          }),
        ];
      },
    );
  }

  /** A local person turned down a remote one's request: a Reject of it. */
  @OnOutboxMessage(FRIEND_EVENTS.declined, consumer('FriendFederation'))
  declined(event: FriendEvent, context: OutboxHandlerContext): Promise<void> {
    const { id } = context.message;
    return this.send(
      context,
      event.toActorId,
      event.fromActorId,
      async ({ remote, actorUri }) =>
        event.followUri
          ? [rejectOf(actorUri, remote.uri, event.followUri, id)]
          : [],
      { withHidden: true },
    );
  }

  /** A local person took back their request: an Undo of their Follow. */
  @OnOutboxMessage(FRIEND_EVENTS.withdrawn, consumer('FriendFederation'))
  withdrawn(event: FriendEvent, context: OutboxHandlerContext): Promise<void> {
    const { id } = context.message;
    return this.send(
      context,
      event.fromActorId,
      event.toActorId,
      async ({ remote, actorUri }) =>
        event.followUri
          ? [undoOf(actorUri, remote.uri, event.followUri, id)]
          : [],
      { withHidden: true },
    );
  }

  /**
   * A local person ended a friendship: an Undo of their Follow, then a
   * Reject of the other's, so both follows end there too. One the remote
   * person ended (RemoteFriendships) sends nothing from here: FollowActivities
   * sends what ends its other half.
   */
  @OnOutboxMessage(FRIEND_EVENTS.removed, consumer('FriendFederation'))
  removed(
    event: FriendRemovedEvent,
    context: OutboxHandlerContext,
  ): Promise<void> {
    const { id } = context.message;
    return this.send(
      context,
      event.actorId,
      event.otherActorId,
      async ({ remote, actorUri }) => [
        ...(event.outgoingUri
          ? [undoOf(actorUri, remote.uri, event.outgoingUri, id)]
          : []),
        ...(event.incomingUri
          ? [rejectOf(actorUri, remote.uri, event.incomingUri, id)]
          : []),
      ],
      { withHidden: true },
    );
  }

  /**
   * Hands what `build` makes, from the local person `localId` to the remote
   * one `remoteId`, to Fedify, one activity after the other, in the try of
   * the message `context` is of. Nothing when the one isn't local and seen
   * by other servers (hidden from them too, with `withHidden`, for what
   * ends something), or the other isn't remote.
   */
  private send(
    context: OutboxHandlerContext,
    localId: string,
    remoteId: string,
    build: (sides: Sides) => Promise<Activity[]>,
    options: FindOptions = {},
  ): Promise<void> {
    return this.handOffs.run(
      context,
      this.logger,
      'Sending a friendship change failed',
      async (handOff) => {
        // The remote side first: most friendships are between people here.
        const remote = await this.actors.findById(remoteId);
        if (!remote || remote.domain === null) return;
        const local = await this.federated.findById(localId, options);
        if (!local) return;
        const actorUri = handOff.ctx.getActorUri(local.identifier);
        for (const activity of await build({ remote, actorUri })) {
          await sendFriendActivity(
            handOff,
            local.identifier,
            remote,
            recipientOf(remote),
            activity,
            this.logger,
            this.federation.allowInsecure,
          );
        }
      },
    );
  }
}
