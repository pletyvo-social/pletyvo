import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsModule } from '../actors/actors.module.js';
import { FederationModule } from '../federation/federation.module.js';
import { FollowsModule } from '../follows/follows.module.js';
import { Group } from '../groups/group.entity.js';
import { GroupsModule } from '../groups/groups.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { StickersModule } from '../stickers/stickers.module.js';
import { MediaModule } from '../media/media.module.js';
import { PersonasModule } from '../personas/personas.module.js';
import { ProfileSettings } from '../profiles/profile-settings.entity.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { RemotePeopleModule } from '../profiles/remote-people.module.js';
import { PostLike } from './post-like.entity.js';
import { PostReaction } from './post-reaction.entity.js';
import { PostMedia } from './post-media.entity.js';
import { Post } from './post.entity.js';
import { PostPolicy } from './post.policy.js';
import {
  FeedController,
  PostsController,
  WallsController,
} from './posts.controller.js';
import { PostsService } from './posts.service.js';
import { WallsService } from './walls.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Post,
      PostMedia,
      PostLike,
      PostReaction,
      // WallsService.visibleOf: many walls at once.
      Actor,
      Group,
      ProfileSettings,
    ]),
    ActorsModule,
    FollowsModule,
    ProfilesModule,
    GroupsModule,
    InstanceModule,
    StickersModule,
    MediaModule,
    PersonasModule,
    FederationModule,
    RemotePeopleModule,
  ],
  controllers: [WallsController, PostsController, FeedController],
  providers: [PostsService, WallsService, PostPolicy],
  exports: [PostsService],
})
export class PostsModule {}
