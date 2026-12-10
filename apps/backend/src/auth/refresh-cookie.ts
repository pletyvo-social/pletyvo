import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Request, Response } from 'express';
import { API_PREFIX } from '../app.setup.js';
import type { Env } from '../config/env.schema.js';
import { durationMs } from '../config/duration.js';

/**
 * The refresh token's cookie: HttpOnly, SameSite=Strict, sent only to the
 * auth routes. Over HTTPS (INSTANCE_URL) it is `__Secure-rt` with Secure;
 * on a plain-HTTP dev instance, `rt` without it.
 */
@Injectable()
export class RefreshCookie {
  readonly name: string;
  private readonly options: CookieOptions;
  private readonly maxAge: number;

  constructor(config: ConfigService<Env, true>) {
    const secure = config
      .get('INSTANCE_URL', { infer: true })
      .startsWith('https:');
    this.name = secure ? '__Secure-rt' : 'rt';
    this.options = {
      httpOnly: true,
      secure,
      sameSite: 'strict',
      path: `/${API_PREFIX}/auth`,
    };
    this.maxAge = durationMs(config.get('REFRESH_TOKEN_TTL', { infer: true }));
  }

  set(response: Response, token: string): void {
    response.cookie(this.name, token, { ...this.options, maxAge: this.maxAge });
  }

  clear(response: Response): void {
    response.clearCookie(this.name, this.options);
  }

  /** The token from the request's cookies, if any (no cookie parser needed). */
  read(request: Request): string | undefined {
    for (const pair of request.headers.cookie?.split(';') ?? []) {
      const at = pair.indexOf('=');
      if (at !== -1 && pair.slice(0, at).trim() === this.name) {
        return pair.slice(at + 1).trim() || undefined;
      }
    }
    return undefined;
  }
}
