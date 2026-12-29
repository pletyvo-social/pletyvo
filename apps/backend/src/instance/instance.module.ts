import { WebPushModule } from '../notifications/web-push.module.js';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CaptchaModule } from '../captcha/captcha.module.js';
import { AdminGuard } from '../moderation/admin.guard.js';
import { InstanceController } from './instance.controller.js';
import { InstanceSettings } from './instance-settings.entity.js';
import { InstanceUrls } from './instance-urls.js';
import { Registration } from './registration.js';
import { ServerRulesController } from './server-rules.controller.js';
import { ServerRules } from './server-rules.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([InstanceSettings]),
    CaptchaModule,
    WebPushModule,
  ],
  controllers: [InstanceController, ServerRulesController],
  providers: [AdminGuard, InstanceUrls, Registration, ServerRules],
  exports: [InstanceUrls, Registration],
})
export class InstanceModule {}
