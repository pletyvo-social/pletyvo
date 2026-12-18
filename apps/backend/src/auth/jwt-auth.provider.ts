import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import { z } from 'zod';
import type { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { isCurrentGeneration } from './session-generation.js';

/** What the provider reads from an access token: the account id. */
const claimsSchema = z.object({ sub: z.uuid() });

/**
 * `Authorization: Bearer <access token>`. Loads the account on every
 * request, so a disabled or deleted account gets 401 at once, whatever its
 * token says, and so does a token issued before a block or a ban (its `gen`
 * is older), also once that is lifted. Nothing about the user is trusted
 * from the claims but `sub` and `gen`.
 */

@Injectable()
export class JwtAuthProvider extends JwtBearerProvider<User> {
  constructor(
    private readonly users: UsersService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  protected async validate(claims: JwtClaims): Promise<User | null> {
    // Signed by us, but checked anyway: a sub that isn't a UUID is a 401, not a database error.
    const parsed = claimsSchema.safeParse(claims);
    if (!parsed.success) return null;
    const user = await this.users.findActiveById(parsed.data.sub);
    return user && isCurrentGeneration(claims, user) ? user : null;
  }
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: User;
  }
}
