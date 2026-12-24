import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  Accept,
  type Activity,
  Invite,
  Join,
  Reject,
  Remove,
  Update,
} from '@fedify/vocab';
import { DataSource } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { GroupMember } from '../groups/group-member.entity.js';
import { FederatedActors } from './federated-actors.service.js';
import {
  consumer,
  type GroupMemberChange,
  GROUP_MEMBER_TOPICS,
} from './federation-outbox.js';
import { FederationService } from './federation.service.js';
import { recipientOf } from './friend-activities.js';
import { FederationHandOffs, type HandOff } from './hand-offs.js';
import { membershipRef } from './membership-copies.js';
import { secureRecipients } from './secure-recipients.js';

/** The group and the remote person a change is about. */
interface Sides {
  group: URL;
  member: Actor;
}

/**
 * The address of the Invite a group sent for a membership: the same for
 * every try, and named again by the Reject that takes it back.
 */
export function inviteId(group: URL, membershipId: string): URL {
  return new URL(`${group.href}#invitations/${membershipId}`);
}

/**
 * Tells a person's server on another Pletyvo server what a group here
 * decided about them (GroupMembersService records it, in the change's
 * transaction): an Invite, an Accept of their Join (a request approved),
 * a Reject of their Join or of the Invite (a request refused, an
 * invitation taken back), a Remove (kicked or banned), an Update of the
 * group with them as its target (another role). Signed by the
 * group. Their server keeps its own person's copy of the membership by
 * these (docs/guide/federation.md); what they do themselves (accept,
 * leave) goes the other way, through the API between servers, and needs
 * nothing sent. One group and person's changes go out in order (the
 * outbox's `pairKey()`, and one ordering key in Fedify's queue), each
 * naming the membership it is about (`membershipRef()`), so one that comes
 * late can't be taken for news of a later membership; an
 * Invite or an Accept still goes only while the row is what the change
 * made.
 */
@Injectable()
export class GroupMembershipFederation {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    private readonly handOffs: FederationHandOffs,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  @OnOutboxMessage(
    GROUP_MEMBER_TOPICS.invited,
    consumer('GroupMembershipFederation'),
  )
  invited(
    change: GroupMemberChange,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.send(context, change, async ({ group, member }) => {
      const row = await this.still(change, 'invited');
      return row
        ? [
            new Invite({
              id: inviteId(group, change.membershipId),
              actor: group,
              object: group,
              target: new URL(member.uri),
              instrument: membershipRef(group, row.id, row.revision),
            }),
          ]
        : [];
    });
  }

  @OnOutboxMessage(
    GROUP_MEMBER_TOPICS.approved,
    consumer('GroupMembershipFederation'),
  )
  approved(
    change: GroupMemberChange,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.send(context, change, async ({ group, member }) => {
      const row = await this.still(change, 'active');
      return row
        ? [
            new Accept({
              id: new URL(`${group.href}#accepts/${context.message.id}`),
              actor: group,
              object: joinOf(member, group),
              instrument: membershipRef(group, row.id, row.revision),
            }),
          ]
        : [];
    });
  }

  @OnOutboxMessage(
    GROUP_MEMBER_TOPICS.refused,
    consumer('GroupMembershipFederation'),
  )
  refused(
    change: GroupMemberChange,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.send(context, change, ({ group, member }) =>
      Promise.resolve([
        new Reject({
          id: new URL(`${group.href}#rejects/${context.message.id}`),
          actor: group,
          object:
            change.was === 'invited'
              ? new Invite({
                  id: inviteId(group, change.membershipId),
                  actor: group,
                  object: group,
                  target: new URL(member.uri),
                })
              : joinOf(member, group),
          instrument: membershipRef(group, change.membershipId),
        }),
      ]),
    );
  }

  @OnOutboxMessage(
    GROUP_MEMBER_TOPICS.removed,
    consumer('GroupMembershipFederation'),
  )
  removed(
    change: GroupMemberChange,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.send(context, change, ({ group, member }) =>
      Promise.resolve([
        new Remove({
          id: new URL(`${group.href}#removes/${context.message.id}`),
          actor: group,
          object: new URL(member.uri),
          target: group,
          instrument: membershipRef(group, change.membershipId),
        }),
      ]),
    );
  }

  /** Another role: an Update of the group for them, so their server reads their membership again. */
  @OnOutboxMessage(
    GROUP_MEMBER_TOPICS.roleChanged,
    consumer('GroupMembershipFederation'),
  )
  roleChanged(
    change: GroupMemberChange,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.send(context, change, async ({ group, member }) => {
      const row = await this.still(change, 'active');
      return row
        ? [
            new Update({
              id: new URL(`${group.href}#roles/${context.message.id}`),
              actor: group,
              object: group,
              target: new URL(member.uri),
              instrument: membershipRef(group, row.id, row.revision),
            }),
          ]
        : [];
    });
  }

  /** The row the change made, while it still has `status`; null otherwise. */
  private async still(
    change: GroupMemberChange,
    status: GroupMember['status'],
  ): Promise<GroupMember | null> {
    const row = await this.db.getRepository(GroupMember).findOneBy({
      id: change.membershipId,
    });
    return row?.status === status && row.memberActorId === change.memberActorId
      ? row
      : null;
  }

  private send(
    context: OutboxHandlerContext,
    change: GroupMemberChange,
    build: (sides: Sides) => Promise<Activity[]>,
  ): Promise<void> {
    return this.handOffs.run(
      context,
      this.logger,
      'Telling a member’s server about their membership failed',
      async (handOff) => {
        const member = await this.actors.findById(change.memberActorId);
        if (!member || member.domain === null) return;
        const group = await this.federated.findById(change.groupActorId);
        if (!group || group.actor.type !== 'group') return;
        const groupUri = handOff.ctx.getActorUri(group.identifier);
        for (const activity of await build({ group: groupUri, member })) {
          await this.deliver(
            handOff,
            group.identifier,
            groupUri,
            member,
            activity,
          );
        }
      },
    );
  }

  private async deliver(
    handOff: HandOff,
    identifier: string,
    group: URL,
    member: Actor,
    activity: Activity,
  ): Promise<void> {
    const [to] = secureRecipients(
      [recipientOf(member)],
      this.federation.allowInsecure,
      this.logger,
    );
    if (!to) return;
    await handOff.send({ identifier }, to, activity, {
      preferSharedInbox: true,
      orderingKey: `group-member:${group.href} ${member.uri}`,
    });
  }
}

/** The person's Join of the group: what an Accept or a Reject of a request names. */
function joinOf(member: Actor, group: URL): Join {
  return new Join({ actor: new URL(member.uri), object: group });
}
