import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AppException } from '../common/app.exception.js';
import { CaptchaVerifier } from './captcha-verifier.js';

/** hCaptcha's response token, as the widget gives it to the web app. */
export const captchaTokenSchema = z.string().min(1).max(16_384);

const bodySchema = z.object({ captchaToken: captchaTokenSchema });

const failed = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'CAPTCHA_FAILED',
    'errors.captcha.failed',
  );

/** For the OpenAPI errors of every route behind `CaptchaGuard`. */
export const CAPTCHA_ERRORS = {
  [HttpStatus.BAD_REQUEST]: {
    CAPTCHA_FAILED:
      'hCaptcha is on and `captchaToken` is missing, malformed, wrong, expired or already used.',
  },
  [HttpStatus.SERVICE_UNAVAILABLE]: {
    CAPTCHA_UNAVAILABLE:
      "hCaptcha is on but couldn't check the token: it didn't answer, or the instance's keys are wrong.",
  },
} as const;

/**
 * With hCaptcha on (HCAPTCHA_* set), the request body must carry a
 * `captchaToken` hCaptcha accepts. Checked before the handler, so a bot
 * costs no password hashing or database work. Off, it lets every request by.
 *
 * Guards run before the validation pipe, so this reads the raw body.
 */
@Injectable()
export class CaptchaGuard implements CanActivate {
  constructor(private readonly captcha: CaptchaVerifier) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.captcha.enabled) return true;
    const body = bodySchema.safeParse(
      context.switchToHttp().getRequest<Request>().body,
    );
    if (!body.success) throw failed();

    switch (await this.captcha.check(body.data.captchaToken)) {
      case 'passed':
        return true;
      case 'failed':
        throw failed();
      case 'unavailable':
        throw new AppException(
          HttpStatus.SERVICE_UNAVAILABLE,
          'CAPTCHA_UNAVAILABLE',
          'errors.captcha.unavailable',
        );
    }
  }
}
