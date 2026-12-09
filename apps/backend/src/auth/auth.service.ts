import { HttpStatus, Injectable } from '@nestjs/common';
import {
  PasswordHasher,
  RefreshTokenError,
  type TokenPair,
  TokenService,
} from '@nestjs/authentication';
import { I18nContext } from '@nestjs/i18n';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { generateActorKeys } from '../actors/actor-keys.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import type { Locale } from '../i18n/locales.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { UsersService } from '../users/users.service.js';
import type { LoginInput, RegisterInput } from './auth.schemas.js';
import {
  hashRefreshToken,
  PostgresRefreshTokenStore,
} from './refresh-token.store.js';

/** A sign-in (refresh token family) as the sessions list shows it. */
export interface Session {
  id: string;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  /** The sign-in this request's refresh cookie belongs to. */
  current: boolean;
}

const sessionEnded = () =>
  new AppException(
    HttpStatus.UNAUTHORIZED,
    'SESSION_ENDED',
    'errors.auth.sessionEnded',
  );

@Injectable()
export class AuthService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly actors: ActorsService,
    private readonly users: UsersService,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly store: PostgresRefreshTokenStore,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
    private readonly i18n: I18nContext,
    private readonly profiles: ProfilesService,
  ) {}

  /** Creates the person, its keys and the account in one transaction, and signs in. */
  async register(input: RegisterInput): Promise<TokenPair> {
    // Both CPU-heavy: done before the transaction, so it doesn't hold a connection.
    const [passwordHash, keys] = await Promise.all([
      this.hasher.hash(input.password),
      generateActorKeys(),
    ]);
    const { user, actor } = await this.db.transaction(async (manager) => {
      const actor = await this.actors.createLocal(
        { type: 'person', name: input.username },
        { manager, keys },
      );
      const user = await this.users.create(
        {
          actorId: actor.id,
          email: input.email,
          passwordHash,
          // Unset: the request's language (Accept-Language, else DEFAULT_LOCALE).
          locale: input.locale ?? (this.i18n.locale as Locale),
        },
        manager,
      );
      await this.profiles.createDefaults(actor.id, manager);
      return { user, actor };
    });
    this.activity.record('user.registered', {
      userId: user.id,
      actorId: actor.id,
    });
    return this.tokens.issue(user.id, { method: 'pwd' });
  }

  /**
   * An unknown email and a wrong password get the same answer, in the same
   * time: the hash is checked (against a dummy) before anything is decided.
   */
  async login({ email, password }: LoginInput): Promise<TokenPair> {
    const found = await this.users.findCredentials(email);
    const valid = await this.hasher.verify(password, found?.passwordHash);
    if (!found || !valid) {
      // The user id when the email is known (repeated failures on one account
      // stand out), never the email.
      this.activity.record('user.sign_in_failed', { userId: found?.user.id });
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'errors.auth.invalidCredentials',
      );
    }
    if (found.user.disabledAt) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'ACCOUNT_DISABLED',
        'errors.auth.accountDisabled',
      );
    }
    if (this.hasher.needsRehash(found.passwordHash)) {
      await this.users.updatePasswordHash(
        found.user.id,
        await this.hasher.hash(password),
      );
    }
    return this.tokens.issue(found.user.id, { method: 'pwd' });
  }

  /**
   * Spends the refresh token for a new pair. A reused token revokes its
   * family; a token of a disabled or deleted account is refused unspent.
   */
  async refresh(token: string | undefined): Promise<TokenPair> {
    if (!token) throw sessionEnded();
    try {
      return await this.tokens.refresh(token, {
        claims: async (claims, userId) => {
          if (!(await this.users.findActiveById(userId)))
            throw new RefreshTokenError('invalid');
          return claims;
        },
      });
    } catch (error) {
      if (error instanceof RefreshTokenError) throw sessionEnded();
      throw error;
    }
  }

  /** Ends the sign-in the refresh token belongs to; nothing to do without one. */
  async logout(token: string | undefined): Promise<void> {
    if (token) await this.tokens.revoke(token);
  }

  async logoutAll(userId: string): Promise<void> {
    await this.tokens.revokeAll(userId);
    this.activity.record('user.signed_out_everywhere', { userId });
  }

  async sessions(
    userId: string,
    refreshToken: string | undefined,
  ): Promise<Session[]> {
    const [families, current] = await Promise.all([
      this.store.listActiveFamilies(userId, new Date(this.clock.now())),
      refreshToken
        ? this.store.familyOf(hashRefreshToken(refreshToken), userId)
        : undefined,
    ]);
    return families.map((family) => ({
      id: family.familyId,
      createdAt: family.createdAt,
      lastUsedAt: family.lastRotatedAt,
      expiresAt: family.expiresAt,
      current: family.familyId === current,
    }));
  }

  /** 404 for a family that isn't the user's, or is already revoked. */
  async endSession(userId: string, familyId: string): Promise<void> {
    if (!(await this.store.revokeUserFamily(userId, familyId))) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'SESSION_NOT_FOUND',
        'errors.auth.sessionNotFound',
      );
    }
    this.activity.record('session.ended', { userId, sessionId: familyId });
  }
}
