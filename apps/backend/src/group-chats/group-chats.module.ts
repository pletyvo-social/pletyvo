import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorsModule } from '../actors/actors.module.js';
import { ClockModule } from '../common/clock.js';
import { E2eeModule } from '../e2ee/e2ee.module.js';
import { FollowsModule } from '../follows/follows.module.js';
import { MediaModule } from '../media/media.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import {
  GroupChat,
  GroupChatKey,
  GroupChatKeyWrap,
  GroupChatMember,
  GroupChatMessage,
  GroupChatProfile,
} from './group-chat.entity.js';
import { GroupChatAttachment } from './group-chat-attachment.entity.js';
import { GroupChatKeys } from './group-chat-keys.service.js';
import { GroupChatReaction } from './group-chat-reaction.entity.js';
import { GroupChatsController } from './group-chats.controller.js';
import { GroupChatsService } from './group-chats.service.js';
import { GroupFiles } from './group-files.service.js';
import { GroupMessagesCleanup } from './group-messages.cleanup.js';
import { GroupMessagesController } from './group-messages.controller.js';
import { GroupMessagesService } from './group-messages.service.js';
import { GroupReactions } from './group-reactions.service.js';
import { GroupRoster } from './group-roster.service.js';

/**
 * Encrypted group chats of people of this server: who is in them, their
 * chat keys and their messages. Built as 1:1 chats are
 * (src/conversations), with one chat key sealed for every member.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      GroupChat,
      GroupChatMember,
      GroupChatKey,
      GroupChatKeyWrap,
      GroupChatProfile,
      GroupChatMessage,
      GroupChatReaction,
      GroupChatAttachment,
    ]),
    ActorsModule,
    ClockModule,
    E2eeModule,
    FollowsModule,
    MediaModule,
    ProfilesModule,
  ],
  controllers: [GroupChatsController, GroupMessagesController],
  providers: [
    GroupRoster,
    GroupChatKeys,
    GroupChatsService,
    GroupMessagesService,
    GroupReactions,
    GroupFiles,
    GroupMessagesCleanup,
  ],
})
export class GroupChatsModule {}
