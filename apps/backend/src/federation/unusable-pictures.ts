import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../common/redis.js';

/** How long a picture that couldn't be had isn't asked for again. */
const UNUSABLE_FOR_S = 24 * 60 * 60;

/**
 * Pictures of remote actors that couldn't be had (refused, not a
 * picture, too big, gone), for a day: a person whose avatar is one isn't
 * asked for it again on each of their activities. A changed address is
 * another picture, asked for at once. Kept in Redis (under REDIS_PREFIX),
 * by the actor and a hash of the address; not in `*_source`, which says
 * where a copy came from.
 */
@Injectable()
export class UnusablePictures {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async remember(actorId: string, url: string): Promise<void> {
    await this.redis.set(this.key(actorId, url), '1', 'EX', UNUSABLE_FOR_S);
  }

  async has(actorId: string, url: string): Promise<boolean> {
    return (await this.redis.exists(this.key(actorId, url))) === 1;
  }

  private key(actorId: string, url: string): string {
    const hash = createHash('sha256').update(url).digest('hex').slice(0, 32);
    return `remote-pictures:unusable:${actorId}:${hash}`;
  }
}
