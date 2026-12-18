import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClockModule } from '../common/clock.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { User } from '../users/user.entity.js';
import { AdminGuard } from './admin.guard.js';
import { ModerationAction } from './moderation-action.entity.js';
import { ModerationController } from './moderation.controller.js';
import { ModerationService } from './moderation.service.js';

/** The server's administrators: blocks, bans and verification (`/admin/*`). */
@Module({
  imports: [
    TypeOrmModule.forFeature([User, ModerationAction]),
    ClockModule,
    ProfilesModule,
    NotificationsModule,
  ],
  controllers: [ModerationController],
  providers: [AdminGuard, ModerationService],
})
export class ModerationModule {}
