import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorsModule } from '../actors/actors.module.js';
import { ClockModule } from '../common/clock.js';
import { E2eeModule } from '../e2ee/e2ee.module.js';
import { FederationBlocksModule } from '../federation-blocks/federation-blocks.module.js';
import { FederationModule } from '../federation/federation.module.js';
import { FollowsModule } from '../follows/follows.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { MessagesModule } from '../messages/messages.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { SignerLimits } from '../rate-limit/signer-limits.js';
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
import { GroupChatNotices } from './group-chat-notices.js';
import { GroupChatReaction } from './group-chat-reaction.entity.js';
import { GroupChatsElsewhere } from './group-chats-elsewhere.service.js';
import { GroupDepartures } from './group-departures.js';
import { GroupFilesElsewhere } from './group-files-elsewhere.service.js';
import {
  RemoteGroupChat,
  RemoteGroupFile,
} from './remote-group-chat.entity.js';
import { GroupChatsApiController } from './group-chats-api.controller.js';
import { GroupChatsApiService } from './group-chats-api.service.js';
import { GroupChatsController } from './group-chats.controller.js';
import { GroupChatsService } from './group-chats.service.js';
import { GroupFiles } from './group-files.service.js';
import { GroupMessagesCleanup } from './group-messages.cleanup.js';
import { GroupMessagesController } from './group-messages.controller.js';
import { GroupMessagesService } from './group-messages.service.js';
import { GroupReactions } from './group-reactions.service.js';
import { GroupRoster } from './group-roster.service.js';
import { GroupStamps } from './group-stamps.js';

/**
 * Encrypted group chats of people of this server: who is in them, their
 * chat keys and their messages, for people of other Pletyvo servers too
 * (GroupChatsApiController); and those of other servers that people here
 * are in (GroupChatsElsewhere). Built as 1:1 chats are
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
      RemoteGroupChat,
      RemoteGroupFile,
    ]),
    ActorsModule,
    ClockModule,
    E2eeModule,
    FederationBlocksModule,
    FederationModule,
    FollowsModule,
    InstanceModule,
    MediaModule,
    MessagesModule,
    ProfilesModule,
  ],
  controllers: [
    GroupChatsController,
    GroupMessagesController,
    GroupChatsApiController,
  ],
  providers: [
    GroupRoster,
    GroupStamps,
    GroupChatKeys,
    GroupChatsService,
    GroupMessagesService,
    GroupReactions,
    GroupFiles,
    GroupMessagesCleanup,
    GroupChatNotices,
    GroupChatsApiService,
    GroupChatsElsewhere,
    GroupFilesElsewhere,
    GroupDepartures,
    SignerLimits,
  ],
})
export class GroupChatsModule {}
