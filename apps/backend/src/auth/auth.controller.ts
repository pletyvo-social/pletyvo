import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser, type TokenPair } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CAPTCHA_ERRORS, CaptchaGuard } from '../captcha/captcha.guard.js';
import { AppException } from '../common/app.exception.js';
import {
  AUTH_THROTTLE,
  REFRESH_THROTTLE,
} from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import { AllowedOriginGuard } from './allowed-origin.guard.js';
import { RegistrationOpenGuard } from './registration-open.guard.js';
import {
  familyIdSchema,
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
  type AccessToken,
  accessTokenSchema,
  type Me,
  meSchema,
  type PendingSignupView,
  pendingSignupSchema,
  type Session,
  sessionListSchema,
} from './auth.views.js';
import { ApiRoute } from '../openapi/api-route.js';
import { RefreshCookie } from './refresh-cookie.js';
import { SIGNUP_SETTINGS, type SignupSettings } from './signup-settings.js';
import { SignupService } from './signup.service.js';

/**
 * Access tokens go in the body (the client keeps them in memory), refresh
 * tokens only in the HttpOnly cookie.
 */
const REFRESH_COOKIE = {
  'Set-Cookie': {
    description:
      'The refresh token: `__Secure-rt` (`rt` when the instance runs on plain http), HttpOnly, SameSite=Strict, Path=/api/v1/auth.',
  },
};
const ORIGIN_CHECK = {
  ORIGIN_NOT_ALLOWED: "The request's Origin isn't the instance's web app.",
};
const REGISTRATION_CLOSED = {
  REGISTRATION_CLOSED:
    'The instance takes no new accounts (ALLOW_NEW_USERS=false).',
};
const SIGNUP_NOT_FOUND = {
  SIGNUP_NOT_FOUND:
    'No such sign-up: it expired (an hour after it began), was finished, or never existed.',
};
const EMAIL_LIMIT = {
  EMAIL_LIMIT: 'The address got 10 codes in the last day; try again later.',
};

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly signups: SignupService,
    private readonly cookie: RefreshCookie,
    @Inject(SIGNUP_SETTINGS) private readonly settings: SignupSettings,
  ) {}

  @ApiRoute({
    summary: 'Create an account and sign in',
    description:
      "Creates the person with an empty profile and signs them in. `locale` defaults to the language of the request. With REQUIRE_EMAIL_CONFIRMATION, creates nothing yet: answers 202 and emails a 6-digit code (valid 10 minutes) for `register/verify`. Then an address that already has an account gets the same answer, so sign-up never tells who is here; its owner is emailed a note instead of a code, and that sign-up can't finish.",
    access: 'public',
    response: {
      status: HttpStatus.CREATED,
      description: 'Signed in.',
      schema: accessTokenSchema,
      headers: REFRESH_COOKIE,
      also: {
        status: HttpStatus.ACCEPTED,
        description:
          'REQUIRE_EMAIL_CONFIRMATION is on: a code is on its way to the address. No cookie.',
        schema: pendingSignupSchema,
      },
    },
    errors: {
      ...CAPTCHA_ERRORS,
      [HttpStatus.CONFLICT]: {
        EMAIL_TAKEN:
          'An account already uses this email (only without REQUIRE_EMAIL_CONFIRMATION).',
        NAME_TAKEN: 'The username is taken (or reserved).',
      },
      [HttpStatus.FORBIDDEN]: { ...REGISTRATION_CLOSED, ...ORIGIN_CHECK },
      [HttpStatus.TOO_MANY_REQUESTS]: EMAIL_LIMIT,
    },
  })
  @Throttle(AUTH_THROTTLE)
  @UseGuards(AllowedOriginGuard, RegistrationOpenGuard, CaptchaGuard)
  @Post('register')
  async register(
    @Body({ schema: registerSchema }) input: RegisterInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccessToken | PendingSignupView> {
    if (this.settings.emailConfirmation) {
      const pending = await this.signups.start(input);
      res.status(HttpStatus.ACCEPTED);
      return pending;
    }
    return this.signedIn(res, await this.auth.register(input));
  }

  @ApiRoute({
    summary: 'Finish a sign-up with its emailed code',
    description:
      'Creates the account of a sign-up that `register` answered with 202, its email confirmed, and signs in. A code works for 10 minutes and takes 5 wrong tries.',
    access: 'public',
    response: {
      status: HttpStatus.CREATED,
      description: 'Signed in.',
      schema: accessTokenSchema,
      headers: REFRESH_COOKIE,
    },
    errors: {
      [HttpStatus.NOT_FOUND]: SIGNUP_NOT_FOUND,
      [HttpStatus.BAD_REQUEST]: {
        CODE_INVALID: 'Not the code that was sent. The code still works.',
        CODE_EXPIRED:
          'The code is older than 10 minutes or took 5 wrong tries: `register/resend` sends a new one.',
      },
      [HttpStatus.CONFLICT]: {
        EMAIL_TAKEN: 'Someone else confirmed this email first.',
        NAME_TAKEN: 'Someone else took this username first.',
      },
      [HttpStatus.FORBIDDEN]: { ...REGISTRATION_CLOSED, ...ORIGIN_CHECK },
    },
  })
  @Throttle(AUTH_THROTTLE)
  @UseGuards(AllowedOriginGuard, RegistrationOpenGuard)
  @Post('register/verify')
  async verifySignup(
    @Body({ schema: verifySignupSchema }) input: VerifySignupInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccessToken> {
    return this.signedIn(res, await this.signups.verify(input));
  }

  @ApiRoute({
    summary: 'Send a new sign-up code',
    description:
      'A new code for a sign-up that `register` answered with 202; the last one stops working. One a minute, 5 per sign-up (the first included).',
    access: 'public',
    response: {
      description: 'A new code is on its way.',
      schema: pendingSignupSchema,
    },
    errors: {
      ...CAPTCHA_ERRORS,
      [HttpStatus.NOT_FOUND]: SIGNUP_NOT_FOUND,
      [HttpStatus.TOO_MANY_REQUESTS]: {
        RESEND_TOO_SOON: 'Less than a minute since the last code.',
        RESEND_LIMIT: 'The sign-up sent its 5 codes: start again.',
        ...EMAIL_LIMIT,
      },
      [HttpStatus.FORBIDDEN]: { ...REGISTRATION_CLOSED, ...ORIGIN_CHECK },
    },
  })
  @Throttle(AUTH_THROTTLE)
  @UseGuards(AllowedOriginGuard, RegistrationOpenGuard, CaptchaGuard)
  @Post('register/resend')
  resendSignupCode(
    @Body({ schema: resendSignupSchema }) input: ResendSignupInput,
  ): Promise<PendingSignupView> {
    return this.signups.resend(input);
  }

  @ApiRoute({
    summary: 'Sign in with email and password',
    access: 'public',
    response: {
      description: 'Signed in.',
      schema: accessTokenSchema,
      headers: REFRESH_COOKIE,
    },
    errors: {
      ...CAPTCHA_ERRORS,
      [HttpStatus.UNAUTHORIZED]: {
        INVALID_CREDENTIALS: 'No account has this email and password.',
      },
      [HttpStatus.FORBIDDEN]: {
        ACCOUNT_DISABLED: 'The account is banned on this server.',
        ACCOUNT_BLOCKED:
          'An administrator blocked the account for a while: `block` says until when, and why. Told only for the right password.',
        ...ORIGIN_CHECK,
      },
    },
  })
  @Throttle(AUTH_THROTTLE)
  @UseGuards(AllowedOriginGuard, CaptchaGuard)
  @Post('login')
  async login(
    @Body({ schema: loginSchema }) input: LoginInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccessToken> {
    return this.signedIn(res, await this.auth.login(input));
  }

  @ApiRoute({
    summary: 'Get a new access token',
    description:
      'Spends the refresh cookie and sets a new one. A refresh token used twice ends that sign-in on every device it was copied to. A refresh that ends in SESSION_ENDED clears the cookie.',
    access: 'public',
    response: {
      description: 'A new access token.',
      schema: accessTokenSchema,
      headers: REFRESH_COOKIE,
    },
    errors: {
      [HttpStatus.UNAUTHORIZED]: {
        SESSION_ENDED:
          'No cookie, or the sign-in has ended (signed out, expired, or its token was reused).',
      },
      [HttpStatus.FORBIDDEN]: ORIGIN_CHECK,
    },
  })
  @Throttle(REFRESH_THROTTLE)
  @UseGuards(AllowedOriginGuard)
  @Post('refresh')
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccessToken> {
    try {
      return this.signedIn(res, await this.auth.refresh(this.cookie.read(req)));
    } catch (error) {
      // A cookie that can't refresh is no use to the browser. After any other
      // failure (the database didn't answer) it's kept, so the client can retry.
      if (error instanceof AppException && error.errorCode === 'SESSION_ENDED')
        this.cookie.clear(res);
      throw error;
    }
  }

  @ApiRoute({
    summary: 'Sign out on this device',
    description:
      'Ends the sign-in of the refresh cookie and clears it. Needs no access token, so it works after one expires.',
    access: 'public',
    response: { status: HttpStatus.NO_CONTENT, description: 'Signed out.' },
    errors: { [HttpStatus.FORBIDDEN]: ORIGIN_CHECK },
  })
  @UseGuards(AllowedOriginGuard)
  @Post('logout')
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(this.cookie.read(req));
    this.cookie.clear(res);
  }

  @ApiRoute({
    summary: 'Sign out everywhere',
    description:
      'Ends every sign-in of the user. Access tokens already given out keep working until they expire.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Signed out.' },
  })
  @Can.Anyone()
  @Post('logout-all')
  async logoutAll(
    @CurrentUser() user: User,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logoutAll(user.id);
    this.cookie.clear(res);
  }

  @ApiRoute({
    summary: "The signed-in user's account",
    response: { description: 'The account.', schema: meSchema },
  })
  @Can.Anyone()
  @Get('me')
  me(@CurrentUser() user: User): Me {
    return {
      id: user.id,
      actorId: user.actorId,
      username: user.actor?.username ?? '',
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
      locale: user.locale,
      createdAt: user.createdAt,
    };
  }

  @ApiRoute({
    summary: "The user's sign-ins",
    description: 'One per device or browser, most recently used first.',
    response: { description: 'The sign-ins.', schema: sessionListSchema },
  })
  @Can.Anyone()
  @Get('sessions')
  sessions(@CurrentUser() user: User, @Req() req: Request): Promise<Session[]> {
    return this.auth.sessions(user.id, this.cookie.read(req));
  }

  @ApiRoute({
    summary: 'End one sign-in',
    description:
      'Its refresh token stops working; its access tokens work until they expire.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Ended.' },
    errors: {
      [HttpStatus.NOT_FOUND]: {
        SESSION_NOT_FOUND: 'The user has no active sign-in with this id.',
      },
    },
  })
  @Can.Anyone()
  @Delete('sessions/:familyId')
  endSession(
    @CurrentUser() user: User,
    @Param('familyId', { schema: familyIdSchema }) familyId: string,
  ): Promise<void> {
    return this.auth.endSession(user.id, familyId);
  }

  private signedIn(
    res: Response,
    { refreshToken, ...access }: TokenPair,
  ): AccessToken {
    this.cookie.set(res, refreshToken);
    return access;
  }
}
