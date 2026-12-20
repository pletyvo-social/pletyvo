import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  type ChatKeyAddedEvent,
  type ConversationAcceptedEvent,
  type ConversationReadEvent,
  type ConversationRequestedEvent,
  MESSAGE_EVENTS,
  type MessageCreatedEvent,
  type MessageDeletedEvent,
  type MessageReactedEvent,
} from '../conversations/conversation.events.js';
import { User } from '../users/user.entity.js';
import { NotificationStream, type StreamEvent } from './notification-stream.js';
import {
  type MessagePushSource,
  PushSubscriptionsService,
} from './push-subscriptions.service.js';

/**
 * Tells people of what changed in their encrypted conversations
 * (src/conversations emits it, one event per person of this server): their
 * open tabs hear each change, and a new message or chat request is pushed
 * to their browsers. Ids only. Never throws: the message is stored already.
 */
@Injectable()
export class MessageListeners {
  private readonly logger = new Logger('Notifications');

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly live: NotificationStream,
    private readonly push: PushSubscriptionsService,
  ) {}

  @OnEvent(MESSAGE_EVENTS.created)
  async created(event: MessageCreatedEvent): Promise<void> {
    const { conversationId, messageId, senderActorId } = event;
    await this.tell(
      event.actorId,
      { event: 'message', conversationId, messageId },
      // Not their own, and not a waiting request's: that one is pushed
      // once, when it opens.
      event.accepted && event.actorId !== senderActorId
        ? { messageId, conversationId, senderActorId, request: false }
        : null,
    );
  }

  @OnEvent(MESSAGE_EVENTS.requested)
  async requested(event: ConversationRequestedEvent): Promise<void> {
    const { conversationId, messageId, senderActorId } = event;
    await this.tell(
      event.actorId,
      { event: 'chat_request', conversationId },
      { messageId, conversationId, senderActorId, request: true },
    );
  }

  @OnEvent(MESSAGE_EVENTS.deleted)
  async deleted(event: MessageDeletedEvent): Promise<void> {
    const { conversationId, messageId } = event;
    await this.tell(event.actorId, {
      event: 'message_deleted',
      conversationId,
      messageId,
    });
  }

  /** A reaction: their open tabs hear of it; nothing is pushed. */
  @OnEvent(MESSAGE_EVENTS.reacted)
  async reacted(event: MessageReactedEvent): Promise<void> {
    const { conversationId, messageId } = event;
    await this.tell(event.actorId, {
      event: 'message_reaction',
      conversationId,
      messageId,
    });
  }

  @OnEvent(MESSAGE_EVENTS.keyAdded)
  async keyAdded(event: ChatKeyAddedEvent): Promise<void> {
    const { conversationId, keyId } = event;
    await this.tell(event.actorId, {
      event: 'chat_key',
      conversationId,
      keyId,
    });
  }

  @OnEvent(MESSAGE_EVENTS.accepted)
  async accepted(event: ConversationAcceptedEvent): Promise<void> {
    await this.tell(event.actorId, {
      event: 'chat_accepted',
      conversationId: event.conversationId,
    });
  }

  @OnEvent(MESSAGE_EVENTS.read)
  async read(event: ConversationReadEvent): Promise<void> {
    const { conversationId, upTo } = event;
    await this.tell(event.actorId, {
      event: 'messages_read',
      conversationId,
      upTo,
    });
  }

  /**
   * `event` to the open tabs of the person behind `actorId`, and with
   * `push`, a push about the message `messageId` to their browsers.
   */
  private async tell(
    actorId: string,
    event: StreamEvent,
    push: (MessagePushSource & { messageId: string }) | null = null,
  ): Promise<void> {
    try {
      const user = await this.users.findOne({
        select: { id: true },
        where: { actorId },
      });
      if (!user) return;
      await this.live.publish(user.id, event);
      if (!push) return;
      const { messageId, ...message } = push;
      await this.push.enqueueMessage(user.id, messageId, message);
    } catch (error) {
      this.logger.error(
        'Telling of a change in a conversation failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
