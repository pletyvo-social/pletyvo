import { Module } from '@nestjs/common';
import { ActorsModule } from '../actors/actors.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { FriendsController } from './friends.controller.js';
import { FriendsService } from './friends.service.js';

@Module({
  imports: [ActorsModule, InstanceModule, ProfilesModule],
  controllers: [FriendsController],
  providers: [FriendsService],
})
export class FriendsModule {}
