import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsModule } from '../actors/actors.module.js';
import { BackgroundJobsModule } from '../common/background-jobs.js';
import { ClockModule } from '../common/clock.js';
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
import { User } from '../users/user.entity.js';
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
import { PendingPost } from './pending-post.entity.js';
import { PendingPostsController } from './pending-posts.controller.js';
import {
  PENDING_PHOTOS_QUEUE,
  PENDING_POST_JOB_OPTIONS,
  PENDING_VIDEOS_QUEUE,
  PendingPostsJobs,
} from './pending-posts.jobs.js';
import {
  PendingPhotosProcessor,
  PendingVideosProcessor,
} from './pending-posts.processors.js';
import { PendingPosts } from './pending-posts.service.js';
import { PostsService } from './posts.service.js';
import { PublishedDraft } from './published-draft.entity.js';
import { PublishedDrafts } from './published-drafts.js';
import { UploadsCleanup } from './uploads.cleanup.js';
import { WallsService } from './walls.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Post,
      PostMedia,
      PostLike,
      PostReaction,
      PendingPost,
      PublishedDraft,
      User,
      // WallsService.visibleOf: many walls at once.
      Actor,
      Group,
      ProfileSettings,
    ]),
    BullModule.registerQueue(
      {
        name: PENDING_PHOTOS_QUEUE,
        defaultJobOptions: PENDING_POST_JOB_OPTIONS,
      },
      {
        name: PENDING_VIDEOS_QUEUE,
        defaultJobOptions: PENDING_POST_JOB_OPTIONS,
      },
    ),
    BackgroundJobsModule,
    ClockModule,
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
  controllers: [
    WallsController,
    PostsController,
    FeedController,
    PendingPostsController,
  ],
  providers: [
    PostsService,
    WallsService,
    PostPolicy,
    PendingPosts,
    PublishedDrafts,
    UploadsCleanup,
    PendingPostsJobs,
    PendingPhotosProcessor,
    PendingVideosProcessor,
  ],
  exports: [PostsService],
})
export class PostsModule {}
