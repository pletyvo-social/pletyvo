import { type FindOptionsWhere, IsNull, LessThanOrEqual } from 'typeorm';
import type { User } from './user.entity.js';

/**
 * Whether an administrator's block is in force at `now` (epoch ms). It ends
 * at `blockedUntil` itself: from that instant the person signs in again.
 */
export function isBlocked(
  user: Pick<User, 'blockedUntil'>,
  now: number,
): boolean {
  return user.blockedUntil !== null && user.blockedUntil.getTime() > now;
}

/**
 * `where` for an account that may act at `now`: not banned, and not
 * blocked (no block, or one that has ended). Two conditions TypeORM ORs.
 */
export function activeAccountWhere(
  now: Date,
  where: FindOptionsWhere<User>,
): FindOptionsWhere<User>[] {
  return [
    { ...where, disabledAt: IsNull(), blockedUntil: IsNull() },
    { ...where, disabledAt: IsNull(), blockedUntil: LessThanOrEqual(now) },
  ];
}
