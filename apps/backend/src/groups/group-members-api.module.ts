import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorsModule } from '../actors/actors.module.js';
import { FederationModule } from '../federation/federation.module.js';
import { PersonasModule } from '../personas/personas.module.js';
import { Post } from '../posts/post.entity.js';
import { PostsModule } from '../posts/posts.module.js';
import { SignerLimits } from '../rate-limit/signer-limits.js';
import { StickersModule } from '../stickers/stickers.module.js';
import { GroupMembersApiController } from './group-members-api.controller.js';
import { GroupMembersApiService } from './group-members-api.service.js';
import { GroupsModule } from './groups.module.js';

/**
 * The API between Pletyvo servers for members of groups here who live on
 * another server. Its own module: it uses groups and posts, and posts use
 * groups.
 */
@Module({
  imports: [
    StickersModule,
    TypeOrmModule.forFeature([Post]),
    ActorsModule,
    FederationModule,
    GroupsModule,
    PersonasModule,
    PostsModule,
  ],
  controllers: [GroupMembersApiController],
  providers: [SignerLimits, GroupMembersApiService],
})
export class GroupMembersApiModule {}
