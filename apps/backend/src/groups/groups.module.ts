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
  ],
  exports: [GroupsService, GroupMembersService, RemoteGroupsService],
})
export class GroupsModule {}
