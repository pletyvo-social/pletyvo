import { ConfigService } from '@nestjs/config';
import type { AuthenticationModuleAsyncOptions } from '@nestjs/authentication';
import { Clock, ClockModule } from '../common/clock.js';
import type { Env } from '../config/env.schema.js';

/**
 * Access tokens: HS256 JWTs signed with JWT_ACCESS_KEY (used as given: never
 * hashed or padded), ACCESS_TOKEN_TTL. Refresh tokens: single use,
 * REFRESH_TOKEN_TTL each, REFRESH_FAMILY_TTL per sign-in however often it
 * rotates. Both read the time from `Clock`, so tests can move it.
 */
export const authenticationOptions: AuthenticationModuleAsyncOptions = {
  imports: [ClockModule],
  inject: [ConfigService, Clock],
  useFactory: (config: ConfigService<Env, true>, clock: Clock) => {
    const now = () => clock.now();
    const instance = config.get('INSTANCE_URL', { infer: true });
    return {
      accessToken: {
        key: config.get('JWT_ACCESS_KEY', { infer: true }),
        ttl: config.get('ACCESS_TOKEN_TTL', { infer: true }),
        issuer: instance,
        audience: instance,
        now,
      },
      refreshToken: {
        ttl: config.get('REFRESH_TOKEN_TTL', { infer: true }),
        absoluteTtl: config.get('REFRESH_FAMILY_TTL', { infer: true }),
        now,
      },
    };
  },
};
