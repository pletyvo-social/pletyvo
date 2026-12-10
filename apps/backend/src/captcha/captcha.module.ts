import { Module } from '@nestjs/common';
import { CaptchaVerifier } from './captcha-verifier.js';
import { CaptchaGuard } from './captcha.guard.js';

@Module({
  providers: [CaptchaVerifier, CaptchaGuard],
  exports: [CaptchaVerifier, CaptchaGuard],
})
export class CaptchaModule {}
