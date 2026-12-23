import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorsModule } from '../actors/actors.module.js';
import { FollowsModule } from '../follows/follows.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { ProfileAppearance } from './profile-appearance.entity.js';
import { ProfileSettings } from './profile-settings.entity.js';
import { Profile } from './profile.entity.js';
import { ProfilePolicy } from './profile.policy.js';
import { ProfilesService } from './profiles.service.js';

/**
 * People's profiles here. Their client routes (ProfilesController) are
 * RemotePeopleModule's, which answers for people elsewhere too.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Profile, ProfileAppearance, ProfileSettings]),
    ActorsModule,
    FollowsModule,
    InstanceModule,
    MediaModule,
  ],
  providers: [ProfilesService, ProfilePolicy],
  exports: [ProfilesService],
})
export class ProfilesModule {}
