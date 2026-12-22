import { Module } from '@nestjs/common';
import { ActorsModule } from '../actors/actors.module.js';
import { FederationModule } from '../federation/federation.module.js';
import { PostsModule } from '../posts/posts.module.js';
import { PeopleApiController } from './people-api.controller.js';
import { PeopleApiService } from './people-api.service.js';
import { ProfilesModule } from './profiles.module.js';

/**
 * The API between Pletyvo servers for people here. Its own module, as
 * GroupMembersApiModule is: it uses profiles, posts and federation, and
 * those use profiles.
 */
@Module({
  imports: [ActorsModule, FederationModule, PostsModule, ProfilesModule],
  controllers: [PeopleApiController],
  providers: [PeopleApiService],
})
export class PeopleApiModule {}
