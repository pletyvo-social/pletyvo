import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { AppException } from '../common/app.exception.js';
import type { Env } from '../config/env.schema.js';

/**
 * For routes that set or use the refresh cookie: the request must come from
 * the web app (FRONTEND_ORIGIN) or the instance itself. SameSite=Strict keeps
 * the cookie off cross-site requests, but not a cookie being set: without
 * this, another site's form could sign the browser into its own account
 * (login CSRF). It also refuses a request with no `Origin` (browsers send it
 * on every POST and DELETE).
 */
@Injectable()
export class AllowedOriginGuard implements CanActivate {
  private readonly allowed: ReadonlySet<string>;

  constructor(config: ConfigService<Env, true>) {
    this.allowed = new Set([
      config.get('FRONTEND_ORIGIN', { infer: true }),
      new URL(config.get('INSTANCE_URL', { infer: true })).origin,
    ]);
  }

  canActivate(context: ExecutionContext): boolean {
    const origin = context.switchToHttp().getRequest<Request>().headers.origin;
    if (origin && this.allowed.has(origin)) return true;
    throw new AppException(
      HttpStatus.FORBIDDEN,
      'ORIGIN_NOT_ALLOWED',
      'errors.auth.originNotAllowed',
    );
  }
}
