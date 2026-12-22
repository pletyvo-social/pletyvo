import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClockModule } from '../common/clock.js';
import { FederationModule } from '../federation/federation.module.js';
import { FollowsModule } from '../follows/follows.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { ProfileAppearance } from './profile-appearance.entity.js';
import { ProfilesController } from './profiles.controller.js';
import { ProfilesModule } from './profiles.module.js';
import { RemotePeopleService } from './remote-people.service.js';

/**
 * People on other Pletyvo servers, relayed for people here
 * (RemotePeopleService), and the client routes of profiles
 * (ProfilesController), which answer for people here and elsewhere. A
 * module of its own: it uses federation, and federation uses profiles.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ProfileAppearance]),
    ClockModule,
    FederationModule,
    FollowsModule,
    InstanceModule,
    MediaModule,
    ProfilesModule,
  ],
  controllers: [ProfilesController],
  providers: [RemotePeopleService],
  exports: [RemotePeopleService],
})
export class RemotePeopleModule {}
