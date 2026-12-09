import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import type { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';

/**
 * `Authorization: Bearer <access token>`. Loads the account on every
 * request, so a disabled or deleted account gets 401 at once, whatever its
 * token says; nothing about the user is trusted from the claims but `sub`.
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

  protected validate({ sub }: JwtClaims): Promise<User | null> | null {
    return sub ? this.users.findActiveById(sub) : null;
  }
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: User;
  }
}
