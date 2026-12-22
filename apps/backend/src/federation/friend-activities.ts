import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import {
  Accept,
  type Activity,
  Follow,
  type Recipient,
  Reject,
  Undo,
} from '@fedify/vocab';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { FederatedActors } from './federated-actors.service.js';
import {
  consumer,
  FOLLOW_TOPICS,
  type FollowActivity,
  type TurnedDownFollow,
} from './federation-outbox.js';
import { FederationService } from './federation.service.js';
import { FederationHandOffs, type HandOff } from './hand-offs.js';
import { secureRecipients } from './secure-recipients.js';

/** Where to deliver to a remote actor, from its row. */
export function recipientOf(
  actor: Pick<Actor, 'uri' | 'inboxUrl' | 'sharedInboxUrl'>,
): Recipient {
  return {
    id: new URL(actor.uri),
    inboxId: new URL(actor.inboxUrl),
    endpoints: {
      sharedInbox: actor.sharedInboxUrl ? new URL(actor.sharedInboxUrl) : null,
    },
  };
}

/**
 * Hands `activity` from the local actor `identifier` to Fedify for
 * `remote`, in the hand-off of an outbox message (HandOff.send()). Follow
 * traffic between the two goes in Fedify's queue in order: one ordering
 * key per pair, whichever side's change it tells. Not sent at all to an
 * inbox that isn't https unless `allowInsecure` (secureRecipients()). A
 * failure is thrown: the outbox message that sends it is tried again
 * (FederationHandOffs.run()).
 */
export async function sendFriendActivity(
  handOff: HandOff,
  identifier: string,
  remote: Pick<Actor, 'uri'>,
  recipient: Recipient,
  activity: Activity,
  logger: Logger,
  allowInsecure: boolean,
): Promise<void> {
  const [to] = secureRecipients([recipient], allowInsecure, logger);
  if (!to) return;
  const local = handOff.ctx.getActorUri(identifier).href;
  await handOff.send({ identifier }, to, activity, {
    preferSharedInbox: true,
    orderingKey: `friend:${[local, remote.uri].sort().join(' ')}`,
  });
}

/**
 * An Accept, by the local actor `actorUri`, of the remote actor
 * `remoteUri`'s Follow `followUri` of them. Its id is made from `id`, the
 * outbox message's: a message tried again sends the same Accept.
 */
export function acceptOf(
  actorUri: URL,
  remoteUri: string,
  followUri: string,
  id: string,
): Accept {
  return new Accept({
    id: new URL(`#accepts/${id}`, actorUri),
    actor: actorUri,
    object: theirFollow(actorUri, remoteUri, followUri),
  });
}

/** A Reject of the remote actor's Follow `followUri` of the local one (`acceptOf()`). */
export function rejectOf(
  actorUri: URL,
  remoteUri: string,
  followUri: string,
  id: string,
): Reject {
  return new Reject({
    id: new URL(`#rejects/${id}`, actorUri),
    actor: actorUri,
    object: theirFollow(actorUri, remoteUri, followUri),
  });
}

/** An Undo of the local actor's Follow `followUri` of the remote one (`acceptOf()`). */
export function undoOf(
  actorUri: URL,
  remoteUri: string,
  followUri: string,
  id: string,
): Undo {
  return new Undo({
    id: new URL(`#undos/${id}`, actorUri),
    actor: actorUri,
    object: new Follow({
      id: new URL(followUri),
      actor: actorUri,
      object: new URL(remoteUri),
    }),
  });
}

function theirFollow(
  actorUri: URL,
  remoteUri: string,
  followUri: string,
): Follow {
  return new Follow({
    id: new URL(followUri),
    actor: new URL(remoteUri),
    object: actorUri,
  });
}

/**
 * Sends what a change made by another server's activity tells it back
 * (`FOLLOW_TOPICS`), once committed: the Accept of a Follow that made a
 * friend request a friendship, or a group's follower; the Reject or Undo
 * that ends the other half of a friendship it ended (RemoteFriendships);
 * the Reject of a Follow nobody here could answer (InboxHandlers). In the
 * pair's turn, after what their earlier changes send (`pairKey()`), as
 * FriendFederation's. An Accept goes only from an actor other servers may
 * see; what ends something, from a person who hid their profile since too
 * (FederatedActors). A failure is thrown, and the message tried again.
 */
@Injectable()
export class FollowActivities {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly handOffs: FederationHandOffs,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
  ) {}

  @OnOutboxMessage(FOLLOW_TOPICS.activity, consumer('FollowActivities'))
  activity(
    { type, localActorId, remoteActorId, followUri }: FollowActivity,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.handOffs.run(
      context,
      this.logger,
      `Sending a ${type} activity failed`,
      async (handOff) => {
        const remote = await this.actors.findById(remoteActorId);
        if (!remote || remote.domain === null) return;
        // An Accept goes from who other servers see, and from a person who
        // hid their profile to their friend (FindOptions.friends): the
        // answer to the follow back that ends their own request.
        const local = await this.federated.findById(localActorId, {
          withHidden: type !== 'Accept',
          friends: [remoteActorId],
        });
        if (!local) return;
        const actorUri = handOff.ctx.getActorUri(local.identifier);
        const build =
          type === 'Accept' ? acceptOf : type === 'Reject' ? rejectOf : undoOf;
        const activity = build(
          actorUri,
          remote.uri,
          followUri,
          context.message.id,
        );
        if (local.actor.type === 'group') {
          // To the follower's own inbox, with no ordering key: a group's
          // follows send nothing else to keep its Accept in order with.
          const [to] = secureRecipients(
            [recipientOf(remote)],
            this.federation.allowInsecure,
            this.logger,
          );
          if (to)
            await handOff.send({ identifier: local.identifier }, to, activity);
          return;
        }
        await sendFriendActivity(
          handOff,
          local.identifier,
          remote,
          recipientOf(remote),
          activity,
          this.logger,
          this.federation.allowInsecure,
        );
      },
    );
  }

  @OnOutboxMessage(FOLLOW_TOPICS.turnedDown, consumer('FollowActivities'))
  turnedDown(
    { localActorId, follower, followUri }: TurnedDownFollow,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.handOffs.run(
      context,
      this.logger,
      'Sending a Reject activity failed',
      async (handOff) => {
        const local = await this.federated.findById(localActorId, {
          withHidden: true,
        });
        if (!local) return;
        const actorUri = handOff.ctx.getActorUri(local.identifier);
        await sendFriendActivity(
          handOff,
          local.identifier,
          follower,
          recipientOf(follower),
          rejectOf(actorUri, follower.uri, followUri, context.message.id),
          this.logger,
          this.federation.allowInsecure,
        );
      },
    );
  }
}
