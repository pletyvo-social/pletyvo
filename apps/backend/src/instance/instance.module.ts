import { Module } from '@nestjs/common';
import { CaptchaModule } from '../captcha/captcha.module.js';
import { InstanceController } from './instance.controller.js';
import { InstanceUrls } from './instance-urls.js';

@Module({
  imports: [CaptchaModule],
  controllers: [InstanceController],
  providers: [InstanceUrls],
  exports: [InstanceUrls],
})
export class InstanceModule {}
