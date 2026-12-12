import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ClockModule } from '../common/clock.js';
import { Follow } from '../follows/follow.entity.js';
import { GroupMember } from '../groups/group-member.entity.js';
import { Post } from '../posts/post.entity.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { User } from '../users/user.entity.js';
import { NotificationSettings } from './notification-settings.entity.js';
import { Notification } from './notification.entity.js';
import { NotificationListeners } from './notification.listeners.js';
import { NotificationStream } from './notification-stream.js';
import { NotificationsCleanup } from './notifications.cleanup.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';

/**
 * Notifications: written from other modules' events, never called by them,
 * so this module knows nothing of friends, groups or posts beyond their ids.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Notification,
      NotificationSettings,
      User,
      Actor,
      Post,
      Follow,
      GroupMember,
    ]),
    ProfilesModule,
    ClockModule,
  ],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationListeners,
    NotificationsCleanup,
    NotificationStream,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
