import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { ApiHeaderOptions } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { AppException } from '../common/app.exception.js';

/** Which app asks: its platform and version, such as `ios/1.0.0`. */
export const APP_HEADER = 'X-Pletyvo-App';

const appSchema = z.string().trim().min(1).max(64);

/** The header, for the OpenAPI document (`@ApiHeader()`), and the 403 without it. */
export const APP_HEADER_PARAMETER: ApiHeaderOptions = {
  name: APP_HEADER,
  required: true,
  description: "The app's platform and version, such as `ios/1.0.0`.",
  schema: { type: 'string', minLength: 1, maxLength: 64 },
};
export const APP_HEADER_ERROR = {
  APP_HEADER_REQUIRED: `The request has no \`${APP_HEADER}\` header.`,
};

/**
 * For the phone app's sign-in routes, what `AllowedOriginGuard` is for the
 * web app's: no page of another site can use them in a visitor's browser. A
 * page can't send this header without the browser asking the server first,
 * and CORS allows only the web app (FRONTEND_ORIGIN).
 */
@Injectable()
export class AppRequestGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (appSchema.safeParse(request.get(APP_HEADER)).success) return true;
    throw new AppException(
      HttpStatus.FORBIDDEN,
      'APP_HEADER_REQUIRED',
      'errors.auth.appHeaderRequired',
    );
  }
}
