import {
  Body,
  Controller,
  Delete,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import type { Request } from 'express';
import { AllowedOriginGuard } from '../auth/allowed-origin.guard.js';
import { RefreshCookie } from '../auth/refresh-cookie.js';
import {
  hashRefreshToken,
  PostgresRefreshTokenStore,
} from '../auth/refresh-token.store.js';
import { ApiRoute } from '../openapi/api-route.js';
import type { User } from '../users/user.entity.js';
import {
  type PushSubscriptionInput,
  pushSubscriptionSchema,
  type PushUnsubscribeInput,
  pushUnsubscribeSchema,
} from './push-subscription.schemas.js';
import { PushSubscriptionsService } from './push-subscriptions.service.js';

/**
 * The browser's Web Push subscription for this sign-in. Under `/auth`, as
 * the refresh cookie (which names the sign-in) only goes there: the
 * subscription ends with the sign-in.
 */
@Controller('auth/push-subscription')
@UseGuards(AllowedOriginGuard)
export class PushSubscriptionsController {
  constructor(
    private readonly push: PushSubscriptionsService,
    private readonly cookie: RefreshCookie,
    private readonly sessions: PostgresRefreshTokenStore,
  ) {}

  @ApiRoute({
    summary: 'Push notifications to this browser',
    description:
      "What `pushManager.subscribe()` gave, with the server's `push.publicKey` from `GET /instance`. One per sign-in (the refresh cookie's): a new one replaces it, and it ends when the sign-in does. Each new notification is then pushed: who did what and where it leads, never what anyone wrote.",
    response: { status: HttpStatus.NO_CONTENT, description: 'Subscribed.' },
    errors: {
      [HttpStatus.UNAUTHORIZED]: {
        SESSION_ENDED: 'No refresh cookie, or its sign-in has ended.',
      },
      [HttpStatus.FORBIDDEN]: {
        ORIGIN_NOT_ALLOWED: 'The request comes from another site.',
      },
      [HttpStatus.NOT_FOUND]: {
        PUSH_DISABLED: 'Push is off on this server (no VAPID keys).',
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        PUSH_ENDPOINT_UNSUPPORTED:
          "The endpoint isn't at a browser's push service this server sends to.",
      },
    },
  })
  @Can.Anyone()
  @Post()
  async subscribe(
    @Body({ schema: pushSubscriptionSchema }) input: PushSubscriptionInput,
    @CurrentUser() user: User,
    @Req() req: Request,
  ): Promise<void> {
    const token = this.cookie.read(req);
    const familyId = token
      ? await this.sessions.familyOf(hashRefreshToken(token), user.id)
      : undefined;
    await this.push.subscribe(user, familyId, input);
  }

  @ApiRoute({
    summary: 'Stop pushing notifications to this browser',
    description:
      'Unsubscribing an endpoint that is gone already changes nothing.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Unsubscribed.' },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        ORIGIN_NOT_ALLOWED: 'The request comes from another site.',
      },
    },
  })
  @Can.Anyone()
  @Delete()
  unsubscribe(
    @Body({ schema: pushUnsubscribeSchema }) input: PushUnsubscribeInput,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.push.unsubscribe(user, input.endpoint);
  }
}
