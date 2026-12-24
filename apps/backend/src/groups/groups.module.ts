import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorsModule } from '../actors/actors.module.js';
import { ClockModule } from '../common/clock.js';
import { FederationBlocksModule } from '../federation-blocks/federation-blocks.module.js';
import { FederationModule } from '../federation/federation.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { ProfileAppearance } from '../profiles/profile-appearance.entity.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { Actor } from '../actors/actor.entity.js';
import { Post } from '../posts/post.entity.js';
import { RemoteGroup } from './remote-group.entity.js';
import { StickersModule } from '../stickers/stickers.module.js';
import { RemoteGroupModeration } from './remote-group-moderation.service.js';
import { RemoteGroupPersonas } from './remote-group-personas.service.js';
import { RemoteGroupStickers } from './remote-group-stickers.service.js';
import { RemoteSticker } from './remote-sticker.entity.js';
import { RemoteGroupWriting } from './remote-group-writing.service.js';
import { RemoteGroupsService } from './remote-groups.service.js';
import { GroupMembersService } from './group-members.service.js';
import { GroupMember } from './group-member.entity.js';
import { Group } from './group.entity.js';
import { GroupPolicy } from './group.policy.js';
import {
  GroupMembersController,
  GroupsController,
  GroupTopicsController,
} from './groups.controller.js';
import { GroupsService } from './groups.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Group,
      GroupMember,
      ProfileAppearance,
      RemoteGroup,
      RemoteSticker,
      Post,
      Actor,
    ]),
    ActorsModule,
    ClockModule,
    ProfilesModule,
    InstanceModule,
    MediaModule,
    FederationModule,
    FederationBlocksModule,
    StickersModule,
  ],
  controllers: [
    GroupsController,
    GroupMembersController,
    GroupTopicsController,
  ],
  providers: [
    GroupsService,
    GroupMembersService,
    GroupPolicy,
    RemoteGroupsService,
    RemoteGroupWriting,
    RemoteGroupStickers,
    RemoteGroupPersonas,
    RemoteGroupModeration,
  ],
  exports: [
    GroupsService,
    GroupMembersService,
    RemoteGroupsService,
    RemoteGroupWriting,
    RemoteGroupPersonas,
  ],
})
export class GroupsModule {}
