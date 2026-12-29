import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Clock } from '../common/clock.js';
import { FederatedActors } from '../federation/federated-actors.service.js';
import {
  consumer,
  GROUP_CHAT_TOPICS,
  type GroupChatPassed,
} from '../federation/federation-outbox.js';
import { FederationService } from '../federation/federation.service.js';
import { recipientOf } from '../federation/friend-activities.js';
import { FederationHandOffs } from '../federation/hand-offs.js';
import { secureRecipients } from '../federation/secure-recipients.js';
import { buildGroupNotice } from './group-chat-notice.js';
import { GroupChatsService } from './group-chats.service.js';

/**
 * Tells another Pletyvo server what happened in a group chat here that its
 * people are in: one activity for all of them, with ids, and where each of
 * them stands as it is when the message's turn comes. What was written
 * they ask for themselves (GroupChatsApiController).
 */
@Injectable()
export class GroupChatNotices {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly federated: FederatedActors,
    private readonly handOffs: FederationHandOffs,
    private readonly chats: GroupChatsService,
    private readonly clock: Clock,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  @OnOutboxMessage(GROUP_CHAT_TOPICS.told, consumer('GroupChatNotices'))
  told(passed: GroupChatPassed, context: OutboxHandlerContext): Promise<void> {
    const { chatId, groupId, ownerId, actorIds, senderId, ...about } = passed;
    return this.handOffs.run(
      context,
      this.logger,
      'Telling another server of a group chat failed',
      async (handOff) => {
        // Hidden from other servers or not: their people are in it already.
        const owner = await this.federated.findById(ownerId, {
          withHidden: true,
        });
        if (!owner) return;
        const people = await this.db
          .getRepository(Actor)
          .findBy({ id: In(actorIds) });
        const to = secureRecipients(
          people.map(recipientOf),
          this.federation.allowInsecure,
          this.logger,
        );
        if (to.length === 0) return;
        const sender =
          senderId === undefined
            ? undefined
            : await this.db
                .getRepository(Actor)
                .findOne({ select: { uri: true }, where: { id: senderId } });
        // Before it is read: what changes while it is, is told of again.
        const at = new Date(this.clock.now()).toISOString();
        const now = await this.chats.standings(chatId, actorIds);
        await handOff.send(
          { identifier: owner.identifier },
          to,
          buildGroupNotice(owner.actor, context.message.id, {
            v: 1,
            chatId,
            groupId,
            ...about,
            at,
            sender: sender?.uri,
            people: people.map((one) => ({
              member: one.uri,
              now: now.get(one.id) ?? null,
            })),
          }),
          {
            preferSharedInbox: true,
            orderingKey: `group-chat:${chatId}`,
          },
        );
      },
    );
  }
}
