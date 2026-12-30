import {
  Body,
  Controller,
  Delete,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiHeader } from '@nestjs/swagger';
import {
  APP_HEADER_ERROR,
  APP_HEADER_PARAMETER,
  AppRequestGuard,
} from '../auth/app-request.guard.js';
import {
  hashRefreshToken,
  PostgresRefreshTokenStore,
} from '../auth/refresh-token.store.js';
import { ApiRoute } from '../openapi/api-route.js';
import type { User } from '../users/user.entity.js';
import {
  type AppPushSubscriptionInput,
  appPushSubscriptionSchema,
  type PushUnsubscribeInput,
  pushUnsubscribeSchema,
} from './push-subscription.schemas.js';
import { PushSubscriptionsService } from './push-subscriptions.service.js';

/**
 * The phone app's push subscription for this sign-in, as
 * `PushSubscriptionsController` has the browser's: the refresh token, which
 * names the sign-in, comes in the body.
 */
@ApiHeader(APP_HEADER_PARAMETER)
@Controller('auth/app/push-subscription')
@UseGuards(AppRequestGuard)
export class AppPushSubscriptionsController {
  constructor(
    private readonly push: PushSubscriptionsService,
    private readonly sessions: PostgresRefreshTokenStore,
  ) {}

  @ApiRoute({
    summary: 'Push notifications to this phone',
    description:
      "The phone's address at the push relay (an iPhone) or at Google (Android), made for the server's `push.publicKey` from `GET /instance`, and the keys only the phone can read a push with. One per sign-in: a new one replaces it, and it ends when the sign-in does. What is pushed is what a browser gets: who did what and where it leads, never what anyone wrote.",
    response: { status: HttpStatus.NO_CONTENT, description: 'Subscribed.' },
    errors: {
      [HttpStatus.UNAUTHORIZED]: {
        SESSION_ENDED:
          "The refresh token isn't one of this user's, or its sign-in has ended.",
      },
      [HttpStatus.FORBIDDEN]: APP_HEADER_ERROR,
      [HttpStatus.NOT_FOUND]: {
        PUSH_DISABLED: 'Push is off on this server (no VAPID keys).',
      },
      [HttpStatus.UNPROCESSABLE_ENTITY]: {
        PUSH_ENDPOINT_UNSUPPORTED:
          "The endpoint isn't at a push service this server sends to, nor at its push relay (PUSH_RELAY_URL).",
      },
    },
  })
  @Can.Anyone()
  @Post()
  async subscribe(
    @Body({ schema: appPushSubscriptionSchema })
    { refreshToken, ...subscription }: AppPushSubscriptionInput,
    @CurrentUser() user: User,
  ): Promise<void> {
    const familyId = await this.sessions.familyOf(
      hashRefreshToken(refreshToken),
      user.id,
    );
    await this.push.subscribe(user, familyId, subscription);
  }

  @ApiRoute({
    summary: 'Stop pushing notifications to this phone',
    description:
      'Unsubscribing an endpoint that is gone already changes nothing.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Unsubscribed.' },
    errors: { [HttpStatus.FORBIDDEN]: APP_HEADER_ERROR },
  })
  @Can.Anyone()
  @Delete()
  unsubscribe(
    @Body({ schema: pushUnsubscribeSchema }) { endpoint }: PushUnsubscribeInput,
    @CurrentUser() user: User,
  ): Promise<void> {
    return this.push.unsubscribe(user, endpoint);
  }
}
