import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorKey } from '../actors/actor-key.entity.js';
import { Actor } from '../actors/actor.entity.js';
import { ActorsModule } from '../actors/actors.module.js';
import { ClockModule } from '../common/clock.js';
import { FollowsModule } from '../follows/follows.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { PostLike } from '../posts/post-like.entity.js';
import { PostMedia } from '../posts/post-media.entity.js';
import { Post } from '../posts/post.entity.js';
import { ProfileAppearance } from '../profiles/profile-appearance.entity.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { User } from '../users/user.entity.js';
import { FederatedActors } from './federated-actors.service.js';
import { FederatedPosts } from './federated-posts.service.js';
import { FederationPagesController } from './federation-pages.controller.js';
import { FederationDelivery } from './federation.delivery.js';
import { FederationRoutes } from './federation.routes.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
  FederationService,
} from './federation.service.js';
import { InboxHandlers } from './inbox.handlers.js';
import { RemoteActorLookup } from './remote-actor-lookup.js';
import { UndoneLike } from './undone-like.entity.js';
import { UndoneLikesCleanup } from './undone-likes.cleanup.js';

/**
 * ActivityPub with Fedify: WebFinger, NodeInfo, actors, outboxes, posts,
 * inboxes (Follow, Like, Undo), delivery of new posts to followers, and
 * finding people on other servers by address. Its
 * middleware is mounted by configureApp(), ahead of Nest's.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Actor,
      ActorKey,
      Post,
      PostLike,
      PostMedia,
      ProfileAppearance,
      UndoneLike,
      User,
    ]),
    ActorsModule,
    ClockModule,
    FollowsModule,
    InstanceModule,
    MediaModule,
    ProfilesModule,
  ],
  controllers: [FederationPagesController],
  providers: [
    {
      provide: FEDERATION_SETTINGS,
      useValue: { allowPrivateAddress: false } satisfies FederationSettings,
    },
    FederationService,
    FederatedActors,
    FederatedPosts,
    InboxHandlers,
    FederationRoutes,
    FederationDelivery,
    RemoteActorLookup,
    UndoneLikesCleanup,
  ],
  exports: [FederationService, RemoteActorLookup],
})
export class FederationModule {}
