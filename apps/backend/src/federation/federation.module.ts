import { Group as GroupSettings } from '../groups/group.entity.js';
import { GroupNotices } from './group-notices.js';
import { GroupPeers } from './group-peers.js';
import { RemoteGroupNotices } from './remote-group-notices.js';
import { GroupMembershipFederation } from './group-membership-federation.js';
import { MembershipCopies } from './membership-copies.js';
import { RemoteGroupMemberships } from './remote-group-memberships.js';
import { EndedGroupMembership } from '../groups/ended-group-membership.entity.js';
import { GroupMember } from '../groups/group-member.entity.js';
import { RemoteGroup } from '../groups/remote-group.entity.js';
import { Persona } from '../personas/persona.entity.js';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActorKey } from '../actors/actor-key.entity.js';
import { Actor } from '../actors/actor.entity.js';
import { ActorsModule } from '../actors/actors.module.js';
import { BackgroundJobsModule } from '../common/background-jobs.js';
import { ClockModule } from '../common/clock.js';
import { RedisModule } from '../common/redis.js';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { E2eeModule } from '../e2ee/e2ee.module.js';
import { FederationBlocksModule } from '../federation-blocks/federation-blocks.module.js';
import type { Env } from '../config/env.schema.js';
import { FollowsModule } from '../follows/follows.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { StickersModule } from '../stickers/stickers.module.js';
import { MediaModule } from '../media/media.module.js';
import { PostLike } from '../posts/post-like.entity.js';
import { PostMedia } from '../posts/post-media.entity.js';
import { Post } from '../posts/post.entity.js';
import { ProfileAppearance } from '../profiles/profile-appearance.entity.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { User } from '../users/user.entity.js';
import { ActorFederation } from './actor-federation.js';
import { FederatedActors } from './federated-actors.service.js';
import { FederatedPosts } from './federated-posts.service.js';
import { E2eeFederationController } from './e2ee-federation.controller.js';
import { E2eeFederation } from './e2ee-federation.service.js';
import { FederationPagesController } from './federation-pages.controller.js';
import { BetweenServers } from './between-servers.js';
import { SignedFetch } from './signed-fetch.js';
import { SignedRequests } from './signed-requests.js';
import { FederationDelivery } from './federation.delivery.js';
import { FederationRoutes } from './federation.routes.js';
import { FollowActivities } from './friend-activities.js';
import { FriendFederation } from './friend-federation.js';
import { FederationHandOffs } from './hand-offs.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
  FederationService,
} from './federation.service.js';
import { InboxHandlers } from './inbox.handlers.js';
import { LikeFederation } from './like-federation.js';
import { ReactionFederation } from './reaction-federation.js';
import { MessageFederation } from './message-federation.js';
import { RemoteActorLookup } from './remote-actor-lookup.js';
import { RemoteActorPicturesBackfill } from './remote-actor-pictures.backfill.js';
import {
  REMOTE_ACTOR_PICTURES_JOB_OPTIONS,
  REMOTE_ACTOR_PICTURES_QUEUE,
  RemoteActorPicturesJobs,
} from './remote-actor-pictures.jobs.js';
import { RemoteActorPicturesProcessor } from './remote-actor-pictures.processor.js';
import {
  REMOTE_POST_PICTURES_QUEUE,
  RemotePostPicturesJobs,
} from './remote-post-pictures.jobs.js';
import { RemotePostPicturesProcessor } from './remote-post-pictures.processor.js';
import { RemoteActors } from './remote-actors.js';
import { RemoteE2ee } from './remote-e2ee.js';
import { RemoteGroupChatNotices } from './remote-group-chat-notices.js';
import { RemoteGroupChats } from './remote-group-chats.js';
import { RemoteMessages } from './remote-messages.js';
import { RemoteFriendships } from './remote-friendships.js';
import { RelayedWrite } from './relayed-write.entity.js';
import { RelayedWrites } from './relayed-writes.js';
import { RemotePictures } from './remote-pictures.js';
import { UnusablePictures } from './unusable-pictures.js';
import { RemoteActorUpdates } from './remote-actor-updates.js';
import { RemotePosts } from './remote-posts.js';
import { RemoteWallPosts } from './remote-wall-posts.js';
import { UndoneLike } from './undone-like.entity.js';
import { UndoneLikesCleanup } from './undone-likes.cleanup.js';

/**
 * ActivityPub with Fedify: WebFinger, NodeInfo, actors, outboxes, posts,
 * inboxes (Follow, Accept, Reject, Like, Undo; friend requests from people
 * on other servers; Create, Update and Delete of their posts and comments),
 * delivery of new posts to followers and of comments to the servers that
 * have their post, local people's
 * friendship changes sent to people on other servers, changes of local
 * people's and groups' profiles sent to the servers that show them
 * (ActorFederation), local people's
 * likes of posts and comments written there sent to their servers, and
 * finding people on other servers by address, and encrypted messages
 * between Pletyvo servers: what a conversation sends the other person's
 * server, what other servers ask for with signed requests (which Nest
 * answers), and what this one asks them for; and the APIs between Pletyvo
 * servers that groups and people elsewhere are asked through, with the
 * posts and pictures their answers bring kept here; and copies here of
 * the avatars of people and groups elsewhere, made by a queue of its own
 * (RemoteActorPicturesProcessor), and of the pictures of posts sent here,
 * by another (RemotePostPicturesProcessor). Its middleware is mounted by
 * configureApp(), ahead of Nest's.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Actor,
      ActorKey,
      GroupSettings,
      GroupMember,
      EndedGroupMembership,
      RelayedWrite,
      RemoteGroup,
      Post,
      PostLike,
      PostMedia,
      Persona,
      ProfileAppearance,
      UndoneLike,
      User,
    ]),
    BullModule.registerQueue(
      {
        name: REMOTE_ACTOR_PICTURES_QUEUE,
        defaultJobOptions: REMOTE_ACTOR_PICTURES_JOB_OPTIONS,
      },
      {
        name: REMOTE_POST_PICTURES_QUEUE,
        defaultJobOptions: REMOTE_ACTOR_PICTURES_JOB_OPTIONS,
      },
    ),
    ActorsModule,
    BackgroundJobsModule,
    ClockModule,
    ConversationsModule,
    E2eeModule,
    FederationBlocksModule,
    FollowsModule,
    InstanceModule,
    StickersModule,
    MediaModule,
    ProfilesModule,
    RedisModule,
  ],
  controllers: [FederationPagesController, E2eeFederationController],
  providers: [
    {
      provide: FEDERATION_SETTINGS,
      // One development switch for both: off, as in production, other
      // servers can't make this one reach into its own network.
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): FederationSettings => ({
        allowPrivateAddress: config.get('FEDERATION_ALLOW_INSECURE'),
        httpLookup: config.get('FEDERATION_ALLOW_INSECURE'),
        allowInsecure: config.get('FEDERATION_ALLOW_INSECURE'),
      }),
    },
    FederationService,
    FederatedActors,
    FederatedPosts,
    InboxHandlers,
    RemoteFriendships,
    RemotePosts,
    RemoteActorUpdates,
    FederationRoutes,
    FederationDelivery,
    FederationHandOffs,
    FollowActivities,
    FriendFederation,
    LikeFederation,
    ReactionFederation,
    RemoteActorLookup,
    RemoteActors,
    UndoneLikesCleanup,
    SignedRequests,
    E2eeFederation,
    SignedFetch,
    RemoteE2ee,
    MessageFederation,
    RemoteMessages,
    RemoteGroupChats,
    RemoteGroupChatNotices,
    GroupPeers,
    GroupMembershipFederation,
    GroupNotices,
    RemoteGroupNotices,
    ActorFederation,
    RemoteGroupMemberships,
    MembershipCopies,
    BetweenServers,
    RemotePictures,
    RelayedWrites,
    RemoteWallPosts,
    RemoteActorPicturesJobs,
    RemoteActorPicturesProcessor,
    RemotePostPicturesJobs,
    RemotePostPicturesProcessor,
    RemoteActorPicturesBackfill,
    UnusablePictures,
  ],
  exports: [
    FEDERATION_SETTINGS,
    FederationService,
    FederatedActors,
    FederationHandOffs,
    FederatedPosts,
    RemoteActors,
    RemoteE2ee,
    RemoteMessages,
    RemoteGroupChats,
    GroupPeers,
    RemoteGroupMemberships,
    MembershipCopies,
    SignedRequests,
    SignedFetch,
    BetweenServers,
    RemotePictures,
    RelayedWrites,
    RemoteWallPosts,
    RemoteActorPicturesJobs,
  ],
})
export class FederationModule {}
