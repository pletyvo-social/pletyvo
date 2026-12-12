import { Module } from '@nestjs/common';
import { ActorsModule } from '../actors/actors.module.js';
import { FederationModule } from '../federation/federation.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { PostsModule } from '../posts/posts.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { SearchController } from './search.controller.js';
import { SearchService } from './search.service.js';

@Module({
  imports: [
    ActorsModule,
    FederationModule,
    InstanceModule,
    PostsModule,
    ProfilesModule,
  ],
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
