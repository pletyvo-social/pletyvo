import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import { MEDIA_UPLOAD_THROTTLE } from './rate-limit.module.js';

/**
 * Limits for people of other servers, each on their own: the guard counts
 * requests between servers by server, before it is known who signed them.
 */
@Injectable()
export class SignerLimits {
  constructor(
    @Inject(ThrottlerStorage) private readonly storage: ThrottlerStorage,
  ) {}

  /** Counts `count` pictures the person sends, as MEDIA_UPLOAD_THROTTLE does uploads here; a 429 past it. */
  async pictures(signer: Actor, count: number): Promise<void> {
    const { ttl, limit } = MEDIA_UPLOAD_THROTTLE.default;
    for (let n = 0; n < count; n++) {
      const { isBlocked } = await this.storage.increment(
        `signer-pictures:${signer.id}`,
        ttl,
        limit,
        ttl,
        'default',
      );
      if (isBlocked)
        throw new AppException(
          HttpStatus.TOO_MANY_REQUESTS,
          'TOO_MANY_REQUESTS',
          'errors.http.tooManyRequests',
        );
    }
  }
}
