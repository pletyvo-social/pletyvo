import { WebPushModule } from '../notifications/web-push.module.js';
import { Module } from '@nestjs/common';
import { CaptchaModule } from '../captcha/captcha.module.js';
import { InstanceController } from './instance.controller.js';
import { InstanceUrls } from './instance-urls.js';
import { Registration } from './registration.js';

@Module({
  imports: [CaptchaModule, WebPushModule],
  controllers: [InstanceController],
  providers: [InstanceUrls, Registration],
  exports: [InstanceUrls, Registration],
})
export class InstanceModule {}
