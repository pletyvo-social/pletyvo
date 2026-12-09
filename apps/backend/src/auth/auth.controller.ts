import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  type AccessTokenResult,
  CurrentUser,
  Public,
  type TokenPair,
} from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AUTH_THROTTLE } from '../rate-limit/rate-limit.module.js';
import type { User } from '../users/user.entity.js';
import { AllowedOriginGuard } from './allowed-origin.guard.js';
import {
  familyIdSchema,
  type LoginInput,
  loginSchema,
  type RegisterInput,
  registerSchema,
} from './auth.schemas.js';
import { AuthService, type Session } from './auth.service.js';
import { RefreshCookie } from './refresh-cookie.js';

/** The signed-in user's own account. The email is shown to them only. */
export interface Me {
  id: string;
  actorId: string;
  username: string;
  email: string;
  emailVerified: boolean;
  locale: string;
  createdAt: Date;
}

/**
 * Access tokens go in the body (the client keeps them in memory), refresh
 * tokens only in the HttpOnly cookie.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly cookie: RefreshCookie,
  ) {}

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('register')
  async register(
    @Body({ schema: registerSchema }) input: RegisterInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccessTokenResult> {
    return this.signedIn(res, await this.auth.register(input));
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body({ schema: loginSchema }) input: LoginInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccessTokenResult> {
    return this.signedIn(res, await this.auth.login(input));
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @UseGuards(AllowedOriginGuard)
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccessTokenResult> {
    try {
      return this.signedIn(res, await this.auth.refresh(this.cookie.read(req)));
    } catch (error) {
      // A cookie that can't refresh is no use to the browser.
      this.cookie.clear(res);
      throw error;
    }
  }

  /** Works with an expired access token: it acts on the refresh cookie. */
  @Public()
  @UseGuards(AllowedOriginGuard)
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(this.cookie.read(req));
    this.cookie.clear(res);
  }

  @Can.Anyone()
  @Post('logout-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logoutAll(
    @CurrentUser() user: User,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logoutAll(user.id);
    this.cookie.clear(res);
  }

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

  @Can.Anyone()
  @Get('sessions')
  sessions(@CurrentUser() user: User, @Req() req: Request): Promise<Session[]> {
    return this.auth.sessions(user.id, this.cookie.read(req));
  }

  @Can.Anyone()
  @Delete('sessions/:familyId')
  @HttpCode(HttpStatus.NO_CONTENT)
  endSession(
    @CurrentUser() user: User,
    @Param('familyId', { schema: familyIdSchema }) familyId: string,
  ): Promise<void> {
    return this.auth.endSession(user.id, familyId);
  }

  private signedIn(
    res: Response,
    { refreshToken, ...access }: TokenPair,
  ): AccessTokenResult {
    this.cookie.set(res, refreshToken);
    return access;
  }
}
