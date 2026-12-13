import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  Accept,
  type Activity,
  Follow as FollowActivity,
  Reject,
  Undo,
} from '@fedify/vocab';
import { DataSource } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { newId } from '../common/ids.js';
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
import { logFailure } from './federation-logging.js';
import { FederationService } from './federation.service.js';
import {
  FriendActivityChain,
  recipientOf,
  sendFriendActivity,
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
 * goes out: what came from another server emits the same events with the
 * remote person as the side that acted, and is never sent back. A person
 * other servers can't see asks and accepts nothing there (FriendsService
 * refuses), but still ends what they started while servers could: a
 * request taken back or turned down, a friendship ended. Their actor keeps
 * the keys that check it (FederatedActors).
 *
 * Activities between two people are queued in the order their changes
 * were made: one at a time per pair, with what RemoteFriendships answers
 * (FriendActivityChain: a request read before it was withdrawn can't be
 * queued after its Undo), and in Fedify's queue with one ordering key per
 * pair. What is read when its turn comes is sent only while it is still
 * what the change made. A failure is logged, never thrown: the change is
 * committed already.
 */
@Injectable()
export class FriendFederation {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    private readonly follows: FollowsService,
    private readonly chain: FriendActivityChain,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  /**
   * A local person asked a remote one: their Follow, with the message, while
   * the follow it made stands, found by the Follow's id. Their Follow may
   * have crossed it and made them friends (FollowsService.befriend() writes
   * the rows anew): the person's Follow is still what makes the follow
   * there.
   */
  @OnEvent(FRIEND_EVENTS.requested)
  requested(event: FriendEvent): Promise<void> {
    return this.send(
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
  @OnEvent(FRIEND_EVENTS.accepted)
  accepted(event: FriendAcceptedEvent): Promise<void> {
    return this.send(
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
          new Accept({
            id: new URL(`#accepts/${newId()}`, actorUri),
            actor: actorUri,
            object: new FollowActivity({
              id: new URL(theirs.uri),
              actor: new URL(remote.uri),
              object: actorUri,
            }),
          }),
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
  @OnEvent(FRIEND_EVENTS.declined)
  declined(event: FriendEvent): Promise<void> {
    return this.send(
      event.toActorId,
      event.fromActorId,
      async (sides) =>
        event.followUri ? [rejectOf(sides, event.followUri)] : [],
      { withHidden: true },
    );
  }

  /** A local person took back their request: an Undo of their Follow. */
  @OnEvent(FRIEND_EVENTS.withdrawn)
  withdrawn(event: FriendEvent): Promise<void> {
    return this.send(
      event.fromActorId,
      event.toActorId,
      async (sides) =>
        event.followUri ? [undoOf(sides, event.followUri)] : [],
      { withHidden: true },
    );
  }

  /**
   * A local person ended a friendship: an Undo of their Follow, then a
   * Reject of the other's, so both follows end there too. One the remote
   * person ended (RemoteFriendships) sends nothing back: its other side is
   * the local one (`sendNow()`).
   */
  @OnEvent(FRIEND_EVENTS.removed)
  removed(event: FriendRemovedEvent): Promise<void> {
    return this.send(
      event.actorId,
      event.otherActorId,
      async (sides) => [
        ...(event.outgoingUri ? [undoOf(sides, event.outgoingUri)] : []),
        ...(event.incomingUri ? [rejectOf(sides, event.incomingUri)] : []),
      ],
      { withHidden: true },
    );
  }

  /**
   * Sends what `build` makes from the local person `localId` to the remote
   * one `remoteId`, after what the pair's earlier changes sent. Nothing when
   * the one isn't local and seen by other servers (hidden from them too,
   * with `withHidden`, for what ends something), or the other isn't remote.
   */
  private send(
    localId: string,
    remoteId: string,
    build: (sides: Sides) => Promise<Activity[]>,
    options: FindOptions = {},
  ): Promise<void> {
    return this.chain.run(localId, remoteId, () =>
      this.sendNow(localId, remoteId, build, options),
    );
  }

  private async sendNow(
    localId: string,
    remoteId: string,
    build: (sides: Sides) => Promise<Activity[]>,
    options: FindOptions,
  ): Promise<void> {
    try {
      // The remote side first: most friendships are between people here.
      const remote = await this.actors.findById(remoteId);
      if (!remote || remote.domain === null) return;
      const local = await this.federated.findById(localId, options);
      if (!local) return;
      const ctx = this.federation.context();
      const actorUri = ctx.getActorUri(local.identifier);
      for (const activity of await build({ remote, actorUri })) {
        await sendFriendActivity(
          ctx,
          local.identifier,
          remote,
          recipientOf(remote),
          activity,
          this.logger,
          this.federation.allowInsecure,
        );
      }
    } catch (error) {
      // The change is committed: telling the other server never fails it.
      logFailure(this.logger, 'Sending a friendship change failed', error);
    }
  }
}

/** A Reject of the remote person's Follow `followUri` of the local one. */
function rejectOf({ remote, actorUri }: Sides, followUri: string): Reject {
  return new Reject({
    id: new URL(`#rejects/${newId()}`, actorUri),
    actor: actorUri,
    object: new FollowActivity({
      id: new URL(followUri),
      actor: new URL(remote.uri),
      object: actorUri,
    }),
  });
}

/** An Undo of the local person's Follow `followUri` of the remote one. */
function undoOf({ remote, actorUri }: Sides, followUri: string): Undo {
  return new Undo({
    id: new URL(`#undos/${newId()}`, actorUri),
    actor: actorUri,
    object: new FollowActivity({
      id: new URL(followUri),
      actor: actorUri,
      object: new URL(remote.uri),
    }),
  });
}
