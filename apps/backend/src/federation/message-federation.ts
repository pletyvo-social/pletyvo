import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { Accept, type Activity, Delete } from '@fedify/vocab';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { MessageReactionsService } from '../conversations/message-reactions.service.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { buildChatMessage } from './chat-message.js';
import {
  type FederatedActor,
  FederatedActors,
  type FindOptions,
} from './federated-actors.service.js';
import {
  consumer,
  type ConversationAccepted,
  conversationKey,
  MESSAGE_TOPICS,
  type MessageDeleted,
  type MessageReacted,
  type MessageSent,
  type MessageUnreacted,
} from './federation-outbox.js';
import { FederationService } from './federation.service.js';
import { recipientOf } from './friend-activities.js';
import {
  buildMessageReaction,
  buildMessageUnreaction,
} from './message-reaction.js';
import { FederationHandOffs, type HandOff } from './hand-offs.js';
import { secureRecipients } from './secure-recipients.js';

/**
 * Takes what a local person does in an encrypted conversation with someone
 * on another Pletyvo server to that server (src/conversations records it
 * in the outbox): a message, as a `Create` of a `ChatMessage`
 * (chat-message.ts); a message taken back, as a `Delete` that names it; a
 * request accepted, as an `Accept` that names the request's first message.
 *
 * Each goes to the other person alone, at their own inbox, never a shared
 * one, and over https only (`secureRecipients()`). Only a Pletyvo server
 * is ever sent any: a conversation needs the other person's key record,
 * which no other software answers.
 *
 * What a conversation sends reaches Fedify's queue in the order it
 * happened (the outbox's `conversationKey()`), and leaves it in that order
 * (the same ordering key). Each is built when its turn comes, from what is
 * stored then: nothing for a message that is gone or deleted by then, and
 * nothing new from a person other servers can't see any more (unless to a
 * friend of theirs, who counts as signed in), who can still take back what
 * they sent while they could.
 */
@Injectable()
export class MessageFederation {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly federation: FederationService,
    private readonly handOffs: FederationHandOffs,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    private readonly conversations: ConversationsService,
    private readonly reactions: MessageReactionsService,
    private readonly urls: InstanceUrls,
  ) {}

  @OnOutboxMessage(MESSAGE_TOPICS.sent, consumer('MessageFederation'))
  sent(event: MessageSent, context: OutboxHandlerContext): Promise<void> {
    return this.run(context, 'Create', async (handOff) => {
      const message = await this.conversations.byUri(
        this.urls.message(event.messageId),
      );
      const ciphertext = message?.ciphertext;
      if (!message || !ciphertext || message.deletedAt || message.undelivered)
        return;
      const people = await this.people(
        event.conversationId,
        message.senderActorId,
      );
      if (!people) return;
      const files = await this.conversations.attachmentsOf([message.id]);
      await this.send(
        handOff,
        people,
        event.conversationId,
        buildChatMessage(
          {
            uri: message.uri,
            clientId: message.clientId,
            keyId: message.keyId,
            createdAt: message.createdAt,
            ciphertext,
            retentionMinutes: message.retentionMinutes,
            chatRetention: await this.conversations.chosenRetention(
              event.conversationId,
            ),
          },
          people.sender.actor,
          people.recipient,
          (files.get(message.id) ?? []).map((file) => ({
            id: file.id,
            size: file.byteSize,
          })),
        ),
      );
    });
  }

  @OnOutboxMessage(MESSAGE_TOPICS.deleted, consumer('MessageFederation'))
  deleted(event: MessageDeleted, context: OutboxHandlerContext): Promise<void> {
    return this.run(context, 'Delete', async (handOff) => {
      // Also from a person hidden since: it ends what they sent before.
      const people = await this.people(
        event.conversationId,
        event.senderActorId,
        { withHidden: true },
      );
      if (!people) return;
      const actor = new URL(people.sender.actor.uri);
      await this.send(
        handOff,
        people,
        event.conversationId,
        new Delete({
          id: new URL(`${event.uri}#delete`),
          actor,
          to: new URL(people.recipient.uri),
          object: new URL(event.uri),
        }),
      );
    });
  }

  @OnOutboxMessage(MESSAGE_TOPICS.reacted, consumer('MessageFederation'))
  reacted(event: MessageReacted, context: OutboxHandlerContext): Promise<void> {
    return this.run(context, 'EmojiReact', async (handOff) => {
      // The reaction as it is now: changed since, the newer one goes.
      const found = await this.reactions.forDelivery(
        event.messageId,
        event.actorId,
      );
      if (!found) return;
      const people = await this.people(event.conversationId, event.actorId);
      if (!people) return;
      await this.send(
        handOff,
        people,
        event.conversationId,
        buildMessageReaction(
          found.reaction,
          found.messageUri,
          people.sender.actor,
          people.recipient,
        ),
      );
    });
  }

  @OnOutboxMessage(MESSAGE_TOPICS.unreacted, consumer('MessageFederation'))
  unreacted(
    event: MessageUnreacted,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.run(context, 'Undo', async (handOff) => {
      // Also from a person hidden since, as a Delete.
      const people = await this.people(event.conversationId, event.actorId, {
        withHidden: true,
      });
      if (!people) return;
      await this.send(
        handOff,
        people,
        event.conversationId,
        buildMessageUnreaction(
          event.uri,
          event.messageUri,
          people.sender.actor,
          people.recipient,
          new Date(event.at),
        ),
      );
    });
  }

  @OnOutboxMessage(MESSAGE_TOPICS.accepted, consumer('MessageFederation'))
  accepted(
    event: ConversationAccepted,
    context: OutboxHandlerContext,
  ): Promise<void> {
    return this.run(context, 'Accept', async (handOff) => {
      const conversation = await this.conversations.byId(event.conversationId);
      if (!conversation?.acceptedAt) return;
      const asked = conversation.openedByActorId;
      const accepter =
        asked === conversation.actorLowId
          ? conversation.actorHighId
          : conversation.actorLowId;
      const people = await this.people(conversation.id, accepter);
      if (!people) return;
      // The request is its first message, deleted or declined since or not.
      const first = await this.conversations.firstOf(conversation.id, asked);
      if (!first) return;
      await this.send(
        handOff,
        people,
        conversation.id,
        new Accept({
          id: new URL(this.urls.conversationAccept(conversation.id)),
          actor: new URL(people.sender.actor.uri),
          to: new URL(people.recipient.uri),
          object: new URL(first.uri),
        }),
      );
    });
  }

  private run(
    context: OutboxHandlerContext,
    type: string,
    work: (handOff: HandOff) => Promise<void>,
  ): Promise<void> {
    // The type only: ids and addresses would name people on other servers.
    return this.handOffs.run(
      context,
      this.logger,
      `Sending a ${type} activity of a conversation failed`,
      work,
    );
  }

  /**
   * The local person `senderId` of the conversation, as other servers see
   * them (hidden from them too when the other person is their friend, who
   * counts as signed in), and the other person, when that one is on
   * another server.
   */
  private async people(
    conversationId: string,
    senderId: string,
    options: FindOptions = {},
  ): Promise<{ sender: FederatedActor; recipient: Actor } | null> {
    const conversation = await this.conversations.byId(conversationId);
    if (!conversation) return null;
    const { actorLowId, actorHighId } = conversation;
    const otherId =
      senderId === actorLowId
        ? actorHighId
        : senderId === actorHighId
          ? actorLowId
          : null;
    const recipient = otherId && (await this.actors.findById(otherId));
    if (!recipient || recipient.domain === null || recipient.type !== 'person')
      return null;
    const sender = await this.federated.findById(senderId, {
      ...options,
      friends: [recipient.id],
    });
    if (!sender) return null;
    return { sender, recipient };
  }

  private async send(
    handOff: HandOff,
    { sender, recipient }: { sender: FederatedActor; recipient: Actor },
    conversationId: string,
    activity: Activity,
  ): Promise<void> {
    const [to] = secureRecipients(
      [recipientOf(recipient)],
      this.federation.allowInsecure,
      this.logger,
    );
    if (!to) return;
    await handOff.send({ identifier: sender.identifier }, to, activity, {
      preferSharedInbox: false,
      orderingKey: conversationKey(conversationId),
    });
  }
}
