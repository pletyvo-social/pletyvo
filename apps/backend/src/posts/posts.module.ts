import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorsModule } from '../actors/actors.module.js';
import { FollowsModule } from '../follows/follows.module.js';
import { GroupsModule } from '../groups/groups.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { PostLike } from './post-like.entity.js';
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
    TypeOrmModule.forFeature([Post, PostMedia, PostLike]),
    ActorsModule,
    FollowsModule,
    ProfilesModule,
    GroupsModule,
    InstanceModule,
    MediaModule,
  ],
  controllers: [WallsController, PostsController, FeedController],
  providers: [PostsService, WallsService, PostPolicy],
  exports: [PostsService],
})
export class PostsModule {}
