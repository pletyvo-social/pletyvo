import {
  applyDecorators,
  type ExecutionContext,
  Module,
  SetMetadata,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  normalizeIp,
  ThrottlerGuard,
  ThrottlerModule,
  type ThrottlerOptions,
} from '@nestjs/throttler';
import { DataSource, IsNull, Not } from 'typeorm';
import { z } from 'zod';
import { PhotoAlbum } from '../albums/photo-album.entity.js';
import { addressSchema } from '../instance/address.js';

/**
 * The soft limit for every route: per user when signed in, else per client
 * IP; per route. Counts live in process memory: one instance only, for now.
 */
export const DEFAULT_THROTTLE = { ttl: 60_000, limit: 300 };

/**
 * The stricter limit for sign-in and registration:
 * `@Throttle(AUTH_THROTTLE)` on those routes.
 */
export const AUTH_THROTTLE = { default: { ttl: 60_000, limit: 10 } };

/**
 * Token refresh, 60 a minute per IP: every page load of the app asks for
 * one, by everyone behind one address. Its token can't be guessed, so the
 * limit is for load alone. `@Throttle(REFRESH_THROTTLE)`.
 */
export const REFRESH_THROTTLE = { default: { ttl: 60_000, limit: 60 } };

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
 * Where a route reads the address it may ask another server about: in a
 * param or a field of its body, or, for an album kept from another server
 * (`photo_albums.source_id`), its id in a param (`album`).
 */
type AddressAt =
  | { param: string }
  | { body: string }
  | { param: string; body: string }
  | { album: string };
const ADDRESS_AT = 'pletyvo:address-at';
const ADDRESS_LIMIT = 'pletyvo:address-limit';

/** How many requests a minute that ask another server a route takes, per user. */
const ADDRESSES_A_MINUTE = 30;

/**
 * As many for a group's lists of members and what moderators do there:
 * the app reads four lists at once, and a moderator goes through many
 * people in a row.
 */
export const MEMBERS_A_MINUTE = 120;

/**
 * A route that, given an address (`@name@server`) in a param or a field of
 * its body, asks that server about it, up to a few seconds (a group there,
 * someone to invite there): `@ThrottleAddress({ param: 'slug' })`; or that,
 * given the id of an album kept from another server, asks its owner's
 * server for it: `@ThrottleAddress({ album: 'id' })`. Those requests add
 * to the `address` limit too, 30 a minute per user and route, as
 * SEARCH_ADDRESS_THROTTLE; the same route for a group or an album here
 * keeps the default limit alone. `limit` is for a route the app asks more
 * often.
 */
export const ThrottleAddress = (at: AddressAt, limit = ADDRESSES_A_MINUTE) =>
  applyDecorators(
    SetMetadata(ADDRESS_AT, at),
    SetMetadata(ADDRESS_LIMIT, limit),
  );

/**
 * Whether the request names an address where its route takes one
 * (`@ThrottleAddress()`), or an album kept from another server.
 */
async function namesAddress(
  context: ExecutionContext,
  db: DataSource,
): Promise<boolean> {
  const at = Reflect.getMetadata(ADDRESS_AT, context.getHandler()) as
    AddressAt | undefined;
  if (!at) return false;
  const req = context.switchToHttp().getRequest<{
    params?: Record<string, unknown>;
    body?: Record<string, unknown>;
  }>();
  if ('album' in at) {
    const id = z.uuid().safeParse(req.params?.[at.album]);
    return (
      id.success &&
      db.getRepository(PhotoAlbum).existsBy({
        id: id.data,
        sourceId: Not(IsNull()),
      })
    );
  }
  return [
    'param' in at && req.params?.[at.param],
    'body' in at && req.body?.[at.body],
  ].some((value) => addressSchema.safeParse(value).success);
}

/** The limit of `@ThrottleAddress()` routes, for the requests that name an address. */
export const addressThrottle = (db: DataSource): ThrottlerOptions => ({
  name: 'address',
  ttl: 60_000,
  limit: (context) =>
    (Reflect.getMetadata(ADDRESS_LIMIT, context.getHandler()) as
      number | undefined) ?? ADDRESSES_A_MINUTE,
  skipIf: async (context) => !(await namesAddress(context, db)),
});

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
 * The API between Pletyvo servers for group chats, as
 * GROUP_MEMBERS_API_THROTTLE: every open chat of a server's people asks
 * for each new message there. 6000 a minute per server; each person's own
 * messages and files are counted apart (SignerLimits).
 */
export const GROUP_CHATS_API_THROTTLE = {
  default: { ttl: 60_000, limit: 6000 },
};

/**
 * The API between Pletyvo servers for people here, which other servers
 * ask in the name of theirs, as GROUP_MEMBERS_API_THROTTLE: 1200 a minute
 * per server, `@Throttle(PEOPLE_API_THROTTLE)`.
 */
export const PEOPLE_API_THROTTLE = {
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
 * Inviting to a group chat, also people who are not friends. Enough to
 * fill a group of 100 at once. `@Throttle(GROUP_INVITE_THROTTLE)`, 120 an
 * hour per user.
 */
export const GROUP_INVITE_THROTTLE = {
  default: { ttl: 3_600_000, limit: 120 },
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
    ThrottlerModule.forRootAsync({
      inject: [DataSource],
      useFactory: (db: DataSource) => ({
        throttlers: [DEFAULT_THROTTLE, addressThrottle(db)],
        // Runs after authentication (imported after it), so req.user is set.
        getTracker: trackerOf,
      }),
    }),
  ],
  providers: [
    // useExisting, so tests can replace the guard with overrideProvider(ThrottlerGuard).
    ThrottlerGuard,
    { provide: APP_GUARD, useExisting: ThrottlerGuard },
  ],
})
export class RateLimitModule {}
