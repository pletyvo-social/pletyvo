import {
  Body,
  Controller,
  HttpStatus,
  Inject,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { CaptchaGuard } from '../captcha/captcha.guard.js';
import { ApiRoute } from '../openapi/api-route.js';
import {
  AUTH_THROTTLE,
  REFRESH_THROTTLE,
} from '../rate-limit/rate-limit.module.js';
import {
  type AppLogoutInput,
  appLogoutSchema,
  type AppRefreshInput,
  appRefreshSchema,
} from './app-auth.schemas.js';
import { APP_HEADER, AppRequestGuard } from './app-request.guard.js';
import { AppSignIns } from './app-sign-ins.js';
import {
  type LoginInput,
  loginSchema,
  type RegisterInput,
  registerSchema,
  type ResendSignupInput,
  resendSignupSchema,
  type VerifySignupInput,
  verifySignupSchema,
} from './auth.schemas.js';
import { AuthService } from './auth.service.js';
import {
  type AppTokens,
  appTokensSchema,
  type PendingSignupView,
  pendingSignupSchema,
} from './auth.views.js';
import { RegistrationOpenGuard } from './registration-open.guard.js';
import { signInErrors } from './sign-in.errors.js';
import { SIGNUP_SETTINGS, type SignupSettings } from './signup-settings.js';
import { SignupService } from './signup.service.js';

const HEADER_CHECK = {
  APP_HEADER_REQUIRED: `The request has no \`${APP_HEADER}\` header.`,
};
const ERRORS = signInErrors(HEADER_CHECK);

/**
 * Signing in from the phone app. It has no cookies to rely on, so both
 * tokens travel in the bodies, and these routes neither read nor set a
 * cookie: the app keeps the refresh token in the system's secure storage.
 * Everything else about a sign-in is as in `AuthController`, whose other
 * routes take the app's access token too.
 */
@ApiHeader({
  name: APP_HEADER,
  required: true,
  description: "The app's platform and version, such as `ios/1.0.0`.",
  schema: { type: 'string', minLength: 1, maxLength: 64 },
})
@UseGuards(AppRequestGuard)
@Controller('auth/app')
export class AppAuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly signups: SignupService,
    private readonly signIns: AppSignIns,
    @Inject(SIGNUP_SETTINGS) private readonly settings: SignupSettings,
  ) {}

  @ApiRoute({
    summary: 'Create an account and sign in from the phone app',
    description:
      '`POST /api/v1/auth/register` for the phone app: also there, an instance with REQUIRE_EMAIL_CONFIRMATION creates nothing yet, answers 202 and emails a code for `register/verify`.',
    access: 'public',
    response: {
      status: HttpStatus.CREATED,
      description: 'Signed in.',
      schema: appTokensSchema,
      also: {
        status: HttpStatus.ACCEPTED,
        description:
          'REQUIRE_EMAIL_CONFIRMATION is on: a code is on its way to the address.',
        schema: pendingSignupSchema,
      },
    },
    errors: ERRORS.register,
  })
  @Throttle(AUTH_THROTTLE)
  @UseGuards(RegistrationOpenGuard, CaptchaGuard)
  @Post('register')
  async register(
    @Body({ schema: registerSchema }) input: RegisterInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AppTokens | PendingSignupView> {
    if (this.settings.emailConfirmation) {
      const pending = await this.signups.start(input);
      res.status(HttpStatus.ACCEPTED);
      return pending;
    }
    return this.auth.register(input, 'app');
  }

  @ApiRoute({
    summary: 'Finish a sign-up with its emailed code from the phone app',
    description:
      'Creates the account of a sign-up that `register` answered with 202, its email confirmed, and signs in. A code works for 10 minutes and takes 5 wrong tries.',
    access: 'public',
    response: {
      status: HttpStatus.CREATED,
      description: 'Signed in.',
      schema: appTokensSchema,
    },
    errors: ERRORS.verify,
  })
  @Throttle(AUTH_THROTTLE)
  @UseGuards(RegistrationOpenGuard)
  @Post('register/verify')
  verifySignup(
    @Body({ schema: verifySignupSchema }) input: VerifySignupInput,
  ): Promise<AppTokens> {
    return this.signups.verify(input, 'app');
  }

  @ApiRoute({
    summary: 'Send a new sign-up code from the phone app',
    description:
      'A new code for a sign-up that `register` answered with 202; the last one stops working. One a minute, 5 per sign-up (the first included).',
    access: 'public',
    response: {
      description: 'A new code is on its way.',
      schema: pendingSignupSchema,
    },
    errors: ERRORS.resend,
  })
  @Throttle(AUTH_THROTTLE)
  @UseGuards(RegistrationOpenGuard, CaptchaGuard)
  @Post('register/resend')
  resendSignupCode(
    @Body({ schema: resendSignupSchema }) input: ResendSignupInput,
  ): Promise<PendingSignupView> {
    return this.signups.resend(input);
  }

  @ApiRoute({
    summary: 'Sign in with email and password from the phone app',
    access: 'public',
    response: { description: 'Signed in.', schema: appTokensSchema },
    errors: ERRORS.login,
  })
  @Throttle(AUTH_THROTTLE)
  @UseGuards(CaptchaGuard)
  @Post('login')
  login(@Body({ schema: loginSchema }) input: LoginInput): Promise<AppTokens> {
    return this.auth.login(input, 'app');
  }

  @ApiRoute({
    summary: "Get the phone app's next tokens",
    description:
      'Spends the refresh token for a new pair. When no answer comes, ask again with the same `attempt`: it gives the same refresh token again, as long as that one is unused. Any other second use of a refresh token ends the sign-in. A sign-in lasts for as long as it is used: it ends after 90 days without a refresh (APP_SIGN_IN_TTL).',
    access: 'public',
    response: { description: 'The next tokens.', schema: appTokensSchema },
    errors: {
      [HttpStatus.UNAUTHORIZED]: {
        SESSION_ENDED:
          'The sign-in has ended (signed out, unused for too long, or its token was reused), or no such token was given out.',
      },
      [HttpStatus.FORBIDDEN]: HEADER_CHECK,
    },
  })
  @Throttle(REFRESH_THROTTLE)
  @Post('refresh')
  refresh(
    @Body({ schema: appRefreshSchema }) input: AppRefreshInput,
  ): Promise<AppTokens> {
    return this.signIns.refresh(input);
  }

  @ApiRoute({
    summary: 'Sign out of the phone app',
    description:
      'Ends the sign-in of the refresh token, also of a spent one. Needs no access token, so it works after one expires.',
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Signed out.' },
    errors: { [HttpStatus.FORBIDDEN]: HEADER_CHECK },
  })
  @Post('logout')
  logout(
    @Body({ schema: appLogoutSchema }) { refreshToken }: AppLogoutInput,
  ): Promise<void> {
    return this.auth.logout(refreshToken);
  }
}
