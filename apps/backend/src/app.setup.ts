import { ConsoleLogger, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from './config/env.schema.js';

/** The client REST API lives under this prefix. */
export const API_PREFIX = 'api/v1';

/**
 * Federation paths stay at the root: their URLs are ActivityPub ids and
 * WebFinger/NodeInfo addresses other servers expect (see docs/urls.md).
 */
export const UNPREFIXED_PATHS = [
  '.well-known/{*path}',
  'nodeinfo/{*path}',
  'users/{*path}',
  'groups/{*path}',
  'posts/{*path}',
  'inbox',
];

/**
 * Keys masked in logged objects. String messages are printed as they are, so
 * never interpolate personal data into a message.
 */
const REDACTED_KEYS = [
  'password',
  'passwordHash',
  'email',
  'token',
  'accessToken',
  'refreshToken',
  'authorization',
  'cookie',
  'set-cookie',
  'ip',
];

/** What `main.ts` and the e2e tests share: everything not registered in a module. */
export function configureApp<T extends INestApplication>(app: T): T {
  const config: ConfigService<Env, true> = app.get(ConfigService);
  app.useLogger(
    new ConsoleLogger({
      json: config.get('NODE_ENV', { infer: true }) === 'production',
      redact: REDACTED_KEYS,
    }),
  );
  app.setGlobalPrefix(API_PREFIX, { exclude: UNPREFIXED_PATHS });
  // The web app, with cookies (the refresh token). Federation routes will
  // need their own, open CORS when they arrive.
  app.enableCors({
    origin: config.get('FRONTEND_ORIGIN', { infer: true }),
    credentials: true,
  });
  app.enableShutdownHooks();
  return app;
}
