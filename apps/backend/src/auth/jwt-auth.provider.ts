import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import { z } from 'zod';
import type { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';

/**
 * `Authorization: Bearer <access token>`. Loads the account on every
 * request, so a disabled or deleted account gets 401 at once, whatever its
 * token says; nothing about the user is trusted from the claims but `sub`.
 */
/** What the provider reads from an access token: the account id, nothing else. */
const claimsSchema = z.object({ sub: z.uuid() });

@Injectable()
export class JwtAuthProvider extends JwtBearerProvider<User> {
  constructor(
    private readonly users: UsersService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  protected validate(claims: JwtClaims): Promise<User | null> | null {
    // Signed by us, but checked anyway: a sub that isn't a UUID is a 401, not a database error.
    const parsed = claimsSchema.safeParse(claims);
    return parsed.success ? this.users.findActiveById(parsed.data.sub) : null;
  }
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: User;
  }
}
