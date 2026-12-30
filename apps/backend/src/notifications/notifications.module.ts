import { Persona } from '../personas/persona.entity.js';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Actor } from '../actors/actor.entity.js';
import { AuthModule } from '../auth/auth.module.js';
import { BackgroundJobsModule } from '../common/background-jobs.js';
import { ClockModule } from '../common/clock.js';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { UndoneLike } from '../federation/undone-like.entity.js';
import { Follow } from '../follows/follow.entity.js';
import { GroupMember } from '../groups/group-member.entity.js';
import { Group } from '../groups/group.entity.js';
import { InstanceModule } from '../instance/instance.module.js';
import { PostLike } from '../posts/post-like.entity.js';
import { PostReaction } from '../posts/post-reaction.entity.js';
import { Post } from '../posts/post.entity.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { User } from '../users/user.entity.js';
import { UsersModule } from '../users/users.module.js';
import { AppPushSubscriptionsController } from './app-push-subscriptions.controller.js';
import { MessageListeners } from './message.listeners.js';
import { NotificationSettings } from './notification-settings.entity.js';
import { Notification } from './notification.entity.js';
import { NotificationListeners } from './notification.listeners.js';
import { NotificationStream } from './notification-stream.js';
import { NotificationsCleanup } from './notifications.cleanup.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { PushProcessor } from './push.processor.js';
import { PushSubscription } from './push-subscription.entity.js';
import { PushSubscriptionsController } from './push-subscriptions.controller.js';
import {
  PUSH_QUEUE,
  PushSubscriptionsService,
} from './push-subscriptions.service.js';
import { WebPushModule } from './web-push.module.js';

/**
 * Notifications: written from other modules' events, never called by them,
 * so this module knows nothing of friends, groups or posts beyond their ids.
 * It also carries what the open tabs and the browsers hear of encrypted
 * messages (the stream and the pushes are its own), again from events.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Notification,
      NotificationSettings,
      User,
      Actor,
      Post,
      PostLike,
      PostReaction,
      Follow,
      GroupMember,
      Group,
      Persona,
      PushSubscription,
      UndoneLike,
    ]),
    BullModule.registerQueue({
      name: PUSH_QUEUE,
      defaultJobOptions: {
        // About 30 s, 1, 2, 4 and 8 minutes apart: a push service down a while.
        attempts: 6,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: true,
        removeOnFail: { age: 7 * 24 * 60 * 60 },
      },
    }),
    AuthModule,
    BackgroundJobsModule,
    WebPushModule,
    ProfilesModule,
    ClockModule,
    InstanceModule,
    ConversationsModule,
    UsersModule,
  ],
  controllers: [
    NotificationsController,
    PushSubscriptionsController,
    AppPushSubscriptionsController,
  ],
  providers: [
    NotificationsService,
    NotificationListeners,
    MessageListeners,
    NotificationsCleanup,
    NotificationStream,
    PushSubscriptionsService,
    PushProcessor,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
