import {
  ConsoleLogger,
  type INestApplication,
  LOG_LEVELS,
  type LogLevel,
  type RawBodyRequest,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { json, type Application } from 'express';
import type { IncomingMessage } from 'node:http';
import type { Env } from './config/env.schema.js';
import { blockedSignersMiddleware } from './federation-blocks/blocked-signers.middleware.js';
import { FederationBlocks } from './federation-blocks/federation-blocks.service.js';
import { FederationService } from './federation/federation.service.js';

/**
 * The client REST API is version 1 of a URI-versioned API: every controller
 * gets `/api/v1` unless it says otherwise. Federation controllers declare
 * `version: VERSION_NEUTRAL` and stay at the root, where their URLs are
 * ActivityPub ids and the WebFinger/NodeInfo addresses other servers expect
 * (docs/urls.md). A global prefix couldn't do this: the API's `posts/:id`
 * and federation's `posts/:id` are the same path before the prefix.
 */
/**
 * What main.ts and the e2e tests create the app with. `rawBody` keeps each
 * request's body as it came (`req.rawBody`): the API between Pletyvo servers
 * checks it against the digest its HTTP Signature covers.
 */
export const APP_OPTIONS = { rawBody: true } as const;

export const API_VERSION = '1';
export const API_PREFIX = `api/v${API_VERSION}`;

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

/** The levels a log at `level` (LOG_LEVEL) writes: that one and every one above it. */
export function logLevelsFrom(level: LogLevel): LogLevel[] {
  return LOG_LEVELS.slice(LOG_LEVELS.indexOf(level));
}

/** The URLs routes get: shared with the OpenAPI generator, which has no running app. */
export function configureRouting<T extends INestApplication>(app: T): T {
  return app.enableVersioning({
    type: VersioningType.URI,
    prefix: 'api/v',
    defaultVersion: API_VERSION,
  });
}

/** What `main.ts` and the e2e tests share: everything not registered in a module. */
export function configureApp<T extends INestApplication>(app: T): T {
  const config: ConfigService<Env, true> = app.get(ConfigService);
  app.useLogger(
    new ConsoleLogger({
      json: config.get('NODE_ENV', { infer: true }) === 'production',
      logLevels: logLevelsFrom(config.get('LOG_LEVEL', { infer: true })),
      redact: REDACTED_KEYS,
    }),
  );
  configureRouting(app);
  // Behind a reverse proxy, req.ip is the client's only through a trusted one.
  const express: Application = app.getHttpAdapter().getInstance();
  express.set('trust proxy', config.get('TRUST_PROXY', { infer: true }));
  // Before anything reads them: requests signed by a key of a blocked server
  // are refused, Fedify's and Nest's alike.
  app.use(blockedSignersMiddleware(app.get(FederationBlocks)));
  // Before Nest's body parsers and middleware: ActivityPub, WebFinger and
  // NodeInfo answered by Fedify, with open CORS (FederationService).
  app.use(app.get(FederationService).middleware());
  // A chat key sealed for 100 people is about 180 KB, more than the JSON
  // parser takes everywhere else. Nest looks for parsers by the function's
  // name, so this one stays wrapped.
  // It keeps the body as it came too, for what another server signed.
  const parseGroup = json({
    limit: '512kb',
    verify: (req, _res, body) => {
      (req as RawBodyRequest<IncomingMessage>).rawBody = body;
    },
  });
  for (const path of ['/' + API_PREFIX + '/group-chats', '/group-chats-api'])
    express.use(path, (req, res, next) => parseGroup(req, res, next));
  // The web app, with cookies (the refresh token).
  app.enableCors({
    origin: config.get('FRONTEND_ORIGIN', { infer: true }),
    credentials: true,
  });
  app.enableShutdownHooks();
  return app;
}
