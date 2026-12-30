import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CaptchaVerifier } from '../captcha/captcha-verifier.js';
import { durationMs } from '../config/duration.js';
import type { Env } from '../config/env.schema.js';
import { WebPushService } from '../notifications/web-push.service.js';
import { ApiRoute } from '../openapi/api-route.js';
import { API_LEVEL, type Instance, instanceSchema } from './instance.views.js';
import { Registration } from './registration.js';
import { ServerRules } from './server-rules.service.js';

@Controller('instance')
export class InstanceController {
  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly captcha: CaptchaVerifier,
    private readonly registration: Registration,
    private readonly webPush: WebPushService,
    private readonly rules: ServerRules,
  ) {}

  @ApiRoute({
    summary: 'About this instance',
    description:
      'What the web app and the phone app need before anyone signs in: the name and domain, how much of the API there is, whether sign-up is open, the captcha that sign-up and sign-in need, if any, the largest video, the key for push notifications, and the rules of the server.',
    access: 'public',
    response: { description: 'The instance.', schema: instanceSchema },
  })
  @Get()
  async get(): Promise<Instance> {
    const { siteKey } = this.captcha;
    return {
      name: this.config.get('INSTANCE_NAME', { infer: true }),
      domain: this.config.get('INSTANCE_DOMAIN', { infer: true }),
      apiLevel: API_LEVEL,
      registrationOpen: this.registration.open,
      captcha:
        this.captcha.enabled && siteKey !== null
          ? { provider: 'hcaptcha', siteKey }
          : null,
      video: {
        maxBytes:
          this.config.get('VIDEO_MAX_MB', { infer: true }) * 1024 * 1024,
        maxSeconds:
          durationMs(this.config.get('VIDEO_MAX_DURATION', { infer: true })) /
          1000,
      },
      push: this.webPush.publicKey
        ? { publicKey: this.webPush.publicKey }
        : null,
      rules: await this.rules.list(),
    };
  }
}
