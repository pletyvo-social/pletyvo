import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InstanceModule } from '../instance/instance.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { PostMedia } from './post-media.entity.js';
import { Post } from './post.entity.js';
import { PostPolicy } from './post.policy.js';
import {
  FeedController,
  PostsController,
  WallsController,
} from './posts.controller.js';
import { PostsService } from './posts.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Post, PostMedia]),
    ProfilesModule,
    InstanceModule,
  ],
  controllers: [WallsController, PostsController, FeedController],
  providers: [PostsService, PostPolicy],
  exports: [PostsService],
})
export class PostsModule {}
