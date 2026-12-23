import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Actor } from '../actors/actor.entity.js';
import { AlbumPhoto } from '../albums/album-photo.entity.js';
import { PhotoAlbum } from '../albums/photo-album.entity.js';
import { BackgroundJobsModule } from '../common/background-jobs.js';
import { ClockModule } from '../common/clock.js';
import { FederationModule } from '../federation/federation.module.js';
import { FollowsModule } from '../follows/follows.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { PostMedia } from '../posts/post-media.entity.js';
import { Post } from '../posts/post.entity.js';
import {
  FRIEND_WALLS_JOB_OPTIONS,
  FRIEND_WALLS_QUEUE,
  FriendWallsJobs,
} from './friend-walls.jobs.js';
import { FriendWallsProcessor } from './friend-walls.processor.js';
import { ProfileAppearance } from './profile-appearance.entity.js';
import { ProfilesController } from './profiles.controller.js';
import { ProfilesModule } from './profiles.module.js';
import { RemotePeopleService } from './remote-people.service.js';

/**
 * People on other Pletyvo servers, relayed for people here
 * (RemotePeopleService: their page, wall, albums and photos; AlbumsModule
 * imports it for theirs), with the walls of new friends there brought here
 * by a queue (FriendWallsProcessor), and the client routes of profiles
 * (ProfilesController), which answer for people here and elsewhere. A
 * module of its own: it uses federation, and federation uses profiles.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProfileAppearance,
      Actor,
      PhotoAlbum,
      AlbumPhoto,
      Post,
      PostMedia,
    ]),
    BullModule.registerQueue({
      name: FRIEND_WALLS_QUEUE,
      defaultJobOptions: FRIEND_WALLS_JOB_OPTIONS,
    }),
    BackgroundJobsModule,
    ClockModule,
    FederationModule,
    FollowsModule,
    InstanceModule,
    MediaModule,
    ProfilesModule,
  ],
  controllers: [ProfilesController],
  providers: [RemotePeopleService, FriendWallsJobs, FriendWallsProcessor],
  exports: [RemotePeopleService],
})
export class RemotePeopleModule {}
