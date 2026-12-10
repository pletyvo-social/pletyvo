import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';

/**
 * Whether people can create accounts on this instance (ALLOW_NEW_USERS).
 * Read by the sign-up route and told to the web app, from this one place.
 */
@Injectable()
export class Registration {
  readonly open: boolean;

  constructor(config: ConfigService<Env, true>) {
    this.open = config.get('ALLOW_NEW_USERS', { infer: true });
  }
}
