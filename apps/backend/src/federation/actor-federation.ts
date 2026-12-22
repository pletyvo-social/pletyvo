import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { PUBLIC_COLLECTION, Update } from '@fedify/vocab';
import type { Actor } from '../actors/actor.entity.js';
import {
  FollowsService,
  type RemoteFollower,
} from '../follows/follows.service.js';
import { FederatedActors } from './federated-actors.service.js';
import {
  ACTOR_TOPICS,
  type ActorUpdated,
  consumer,
} from './federation-outbox.js';
import { FederationService } from './federation.service.js';
import { recipientOf } from './friend-activities.js';
import { FederationHandOffs } from './hand-offs.js';
import { secureRecipients } from './secure-recipients.js';

/**
 * Tells other servers that a local person or group changed what they show
 * of it (ProfilesService and GroupsService record it, in the change's
 * transaction): an Update with its actor document as it is when the
 * message's turn comes, from the actor itself, for everyone. A person's goes
 * to the servers of their followers and friends there, and of the groups
 * there they are an active member of (people there see their name and
 * avatar); a group's to the servers of its followers and of its members
 * there. One delivery per server (its shared inbox).
 *
 * A person whose profile is for signed-in people only sends nothing, but
 * once: when they hide it, their hidden document (name, small avatar,
 * keys), so those servers drop what else they kept of them. Opening it
 * again sends the whole document. An actor's Updates go out in the order
 * of its changes (the outbox's `actorKey()`, and one ordering key in
 * Fedify's queue); a message tried again sends the same Update id.
 */
@Injectable()
export class ActorFederation {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly federated: FederatedActors,
    private readonly follows: FollowsService,
    private readonly handOffs: FederationHandOffs,
  ) {}

  @OnOutboxMessage(ACTOR_TOPICS.updated, consumer('ActorFederation'))
  updated(change: ActorUpdated, context: OutboxHandlerContext): Promise<void> {
    return this.handOffs.run(
      context,
      this.logger,
      'Telling other servers of a profile change failed',
      async (handOff) => {
        const found = await this.federated.findById(change.actorId, {
          withHidden: true,
        });
        if (!found || (found.hidden && !change.hidden)) return;
        const to = secureRecipients(
          unique(await this.recipients(found.actor)).map(recipientOf),
          this.federation.allowInsecure,
          this.logger,
        );
        if (to.length === 0) return;
        const { ctx } = handOff;
        const actor = ctx.getActorUri(found.identifier);
        const update = new Update({
          id: new URL(`${actor.href}#updates/${context.message.id}`),
          actor,
          object: await this.federated.document(ctx, found),
          to: PUBLIC_COLLECTION,
        });
        await handOff.send({ identifier: found.identifier }, to, update, {
          preferSharedInbox: true,
          orderingKey: `actor:${actor.href}`,
        });
      },
    );
  }

  /** Whom the actor's changes go to, as the class says. */
  private async recipients(actor: Actor): Promise<RemoteFollower[]> {
    const lists = await Promise.all(
      actor.type === 'group'
        ? [
            this.follows.remoteFollowers([actor.id]),
            this.follows.remoteMembers(actor.id),
          ]
        : [
            this.follows.remoteFollowers([actor.id]),
            this.follows.remoteFriends(actor.id),
            this.follows.remoteGroupsOf(actor.id),
          ],
    );
    return lists.flat();
  }
}

function unique(recipients: RemoteFollower[]): RemoteFollower[] {
  return [...new Map(recipients.map((r) => [r.uri, r])).values()];
}
