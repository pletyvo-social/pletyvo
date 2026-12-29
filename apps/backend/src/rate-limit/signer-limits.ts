import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import {
  ATTACHMENT_UPLOAD_THROTTLE,
  MEDIA_UPLOAD_THROTTLE,
  MESSAGE_SEND_THROTTLE,
  PERSONA_CREATE_THROTTLE,
  SEARCH_ADDRESS_THROTTLE,
} from './rate-limit.module.js';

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
  pictures(signer: Actor, count: number): Promise<void> {
    return this.count('pictures', signer, MEDIA_UPLOAD_THROTTLE.default, count);
  }

  /** Counts a persona the person makes, refused ones too, as PERSONA_CREATE_THROTTLE does here. */
  personas(signer: Actor): Promise<void> {
    return this.count('personas', signer, PERSONA_CREATE_THROTTLE.default, 1);
  }

  /** Counts someone the person has looked up by address, as SEARCH_ADDRESS_THROTTLE does here. */
  lookups(signer: Actor): Promise<void> {
    return this.count('lookups', signer, SEARCH_ADDRESS_THROTTLE.default, 1);
  }

  /** Counts what the person writes in group chats, as MESSAGE_SEND_THROTTLE does here. */
  messages(signer: Actor): Promise<void> {
    return this.count('messages', signer, MESSAGE_SEND_THROTTLE.default, 1);
  }

  /** Counts an encrypted file the person sends, as ATTACHMENT_UPLOAD_THROTTLE does here. */
  files(signer: Actor): Promise<void> {
    return this.count('files', signer, ATTACHMENT_UPLOAD_THROTTLE.default, 1);
  }

  private async count(
    what: string,
    signer: Actor,
    { ttl, limit }: { ttl: number; limit: number },
    times: number,
  ): Promise<void> {
    for (let n = 0; n < times; n++) {
      const { isBlocked } = await this.storage.increment(
        `signer-${what}:${signer.id}`,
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
