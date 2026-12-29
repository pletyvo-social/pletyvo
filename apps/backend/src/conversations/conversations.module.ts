import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorsModule } from '../actors/actors.module.js';
import { ClockModule } from '../common/clock.js';
import { E2eeModule } from '../e2ee/e2ee.module.js';
import { FederationBlocksModule } from '../federation-blocks/federation-blocks.module.js';
import { FollowsModule } from '../follows/follows.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { AttachmentsCleanup } from './attachments.cleanup.js';
import { Block } from './block.entity.js';
import { ConversationKey } from './conversation-key.entity.js';
import { ConversationParticipant } from './conversation-participant.entity.js';
import { Conversation } from './conversation.entity.js';
import { ConversationListeners } from './conversation.listeners.js';
import { ConversationsService } from './conversations.service.js';
import { MessageAttachment } from './message-attachment.entity.js';
import { MessageReactionRemoval } from './message-reaction-removal.entity.js';
import { MessageReaction } from './message-reaction.entity.js';
import { MessageReactionsService } from './message-reactions.service.js';
import { Message } from './message.entity.js';
import { MessageRetentionCleanup } from './message-retention.cleanup.js';

/**
 * Encrypted conversations of two people: what is stored (ciphertext, chat
 * key envelopes, who read what) and the rules of who may write to whom. It
 * has no routes and knows nothing of how other servers are reached: the
 * client API (src/messages) and federation call it, and it records what
 * another server must be told in the outbox.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Conversation,
      ConversationParticipant,
      ConversationKey,
      Message,
      MessageAttachment,
      MessageReaction,
      MessageReactionRemoval,
      Block,
    ]),
    E2eeModule,
    FederationBlocksModule,
    FollowsModule,
    ActorsModule,
    ClockModule,
    InstanceModule,
    MediaModule,
  ],
  providers: [
    ConversationsService,
    MessageReactionsService,
    ConversationListeners,
    AttachmentsCleanup,
    MessageRetentionCleanup,
  ],
  exports: [ConversationsService, MessageReactionsService],
})
export class ConversationsModule {}
