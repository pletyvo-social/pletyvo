import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

/**
 * The soft limit for every route: per user when signed in, else per client
 * IP; per route. Counts live in process memory: one instance only, for now.
 */
export const DEFAULT_THROTTLE = { ttl: 60_000, limit: 300 };

/**
 * The stricter limit for sign-in, registration and token refresh:
 * `@Throttle(AUTH_THROTTLE)` on those routes.
 */
export const AUTH_THROTTLE = { default: { ttl: 60_000, limit: 10 } };

@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [DEFAULT_THROTTLE],
      // Runs after authentication (imported after it), so req.user is set.
      getTracker: (req: { user?: { id: string } | null; ip?: string }) =>
        req.user ? `user:${req.user.id}` : `ip:${req.ip ?? 'unknown'}`,
    }),
  ],
  providers: [
    // useExisting, so tests can replace the guard with overrideProvider(ThrottlerGuard).
    ThrottlerGuard,
    { provide: APP_GUARD, useExisting: ThrottlerGuard },
  ],
})
export class RateLimitModule {}
