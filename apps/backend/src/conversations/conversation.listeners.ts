import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { FRIEND_EVENTS, type FriendEvent } from '../friends/friend.events.js';
import { ConversationsService } from './conversations.service.js';

/**
 * What other modules' events change in conversations. Each runs after the
 * change is committed, on its own: a failure is logged and never fails the
 * request that made the change.
 */
@Injectable()
export class ConversationListeners {
  private readonly logger = new Logger('Conversations');

  constructor(private readonly conversations: ConversationsService) {}

  /** Becoming friends accepts a request that waits between the two. */
  @OnEvent(FRIEND_EVENTS.accepted)
  async friendAccepted({ fromActorId, toActorId }: FriendEvent): Promise<void> {
    try {
      await this.conversations.acceptBetween(fromActorId, toActorId);
    } catch (error) {
      this.logger.error(
        'Accepting the conversation of two new friends failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
