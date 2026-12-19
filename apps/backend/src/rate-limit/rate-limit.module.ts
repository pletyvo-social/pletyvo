import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  normalizeIp,
  ThrottlerGuard,
  ThrottlerModule,
} from '@nestjs/throttler';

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

/**
 * Creating a group makes its key pairs, which costs CPU:
 * `@Throttle(GROUP_CREATE_THROTTLE)`, 10 an hour per user.
 */
export const GROUP_CREATE_THROTTLE = {
  default: { ttl: 3_600_000, limit: 10 },
};

/**
 * Making a persona makes its key pairs too:
 * `@Throttle(PERSONA_CREATE_THROTTLE)`, 10 an hour per user, refused ones
 * counted.
 */
export const PERSONA_CREATE_THROTTLE = {
  default: { ttl: 3_600_000, limit: 10 },
};

/**
 * Uploading a picture decodes and re-encodes it, which costs CPU:
 * `@Throttle(MEDIA_UPLOAD_THROTTLE)`, 30 a minute per user.
 */
export const MEDIA_UPLOAD_THROTTLE = { default: { ttl: 60_000, limit: 30 } };

/**
 * Finding someone by address asks another server, up to a few seconds (in
 * search, and when looking up or asking a friend):
 * `@Throttle(SEARCH_ADDRESS_THROTTLE)`, 30 a minute per user.
 */
export const SEARCH_ADDRESS_THROTTLE = {
  default: { ttl: 60_000, limit: 30 },
};

/**
 * The API between Pletyvo servers for group members: what another server's
 * people ask comes from that server's address, all of them, and the
 * signature that says who asks is checked after the guard. 1200 a minute
 * per server: `@Throttle(GROUP_MEMBERS_API_THROTTLE)`.
 */
export const GROUP_MEMBERS_API_THROTTLE = {
  default: { ttl: 60_000, limit: 1200 },
};

/**
 * Turning encrypted messages on, starting over with new keys, or changing
 * the recovery key: rare, and each replaces what a person's devices rely
 * on. `@Throttle(E2EE_ACCOUNT_THROTTLE)`, 10 an hour per user.
 */
export const E2EE_ACCOUNT_THROTTLE = {
  default: { ttl: 3_600_000, limit: 10 },
};

/**
 * Reading a person's key record, which may ask their server:
 * `@Throttle(E2EE_KEYS_THROTTLE)`, 60 a minute per user.
 */
export const E2EE_KEYS_THROTTLE = { default: { ttl: 60_000, limit: 60 } };

/**
 * Opening a conversation: with someone who is not a friend it is a
 * request, the opening for spam the server can't read.
 * `@Throttle(CONVERSATION_OPEN_THROTTLE)`, 60 an hour per user.
 */
export const CONVERSATION_OPEN_THROTTLE = {
  default: { ttl: 3_600_000, limit: 60 },
};

/**
 * Sending a message, or adding a chat key:
 * `@Throttle(MESSAGE_SEND_THROTTLE)`, 120 a minute per user.
 */
export const MESSAGE_SEND_THROTTLE = { default: { ttl: 60_000, limit: 120 } };

/**
 * Uploading an encrypted file, up to 25 MiB each:
 * `@Throttle(ATTACHMENT_UPLOAD_THROTTLE)`, 30 a minute per user.
 */
export const ATTACHMENT_UPLOAD_THROTTLE = {
  default: { ttl: 60_000, limit: 30 },
};

/**
 * Whose count a request adds to: the signed-in user, else the client's
 * address, IPv6 by its /64 (one household or server), as the guard's own
 * tracker does. `req.ip` is the client's only behind a trusted proxy
 * (TRUST_PROXY).
 */
export function trackerOf(req: {
  user?: { id: string } | null;
  ip?: string;
}): string {
  if (req.user) return `user:${req.user.id}`;
  return `ip:${req.ip ? normalizeIp(req.ip) : 'unknown'}`;
}

@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [DEFAULT_THROTTLE],
      // Runs after authentication (imported after it), so req.user is set.
      getTracker: trackerOf,
    }),
  ],
  providers: [
    // useExisting, so tests can replace the guard with overrideProvider(ThrottlerGuard).
    ThrottlerGuard,
    { provide: APP_GUARD, useExisting: ThrottlerGuard },
  ],
})
export class RateLimitModule {}
