import { Module } from '@nestjs/common';
import { AdminGuard } from './admin.guard.js';
import { ModerationController } from './moderation.controller.js';

/** The server's administrators: blocks, bans and verification (`/admin/*`). */
@Module({
  controllers: [ModerationController],
  providers: [AdminGuard],
})
export class ModerationModule {}
