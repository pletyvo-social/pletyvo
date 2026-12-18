import {
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { Env } from '../config/env.schema.js';

/**
 * A Redis connection for short-lived app state (pending sign-ups), with
 * every key under REDIS_PREFIX. Federation, the queues and the
 * notification stream keep their own connections.
 */
export const REDIS = Symbol('REDIS');

@Injectable()
class RedisCloser implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}

@Module({
  providers: [
    {
      provide: REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const logger = new Logger('Redis');
        // ioredis reconnects by itself; without a listener, each failed
        // attempt would be an unhandled 'error' event.
        return new Redis(config.get('REDIS_URL', { infer: true }), {
          keyPrefix: config.get('REDIS_PREFIX', { infer: true }),
        }).on('error', (error: Error) =>
          logger.warn(`Redis: ${error.message}`),
        );
      },
    },
    RedisCloser,
  ],
  exports: [REDIS],
})
export class RedisModule {}
