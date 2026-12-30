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
import { isBlocked } from '../users/account-state.js';
import type { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { AppSignIns } from './app-sign-ins.js';
import type { LoginInput, RegisterInput } from './auth.schemas.js';
import type { Session } from './auth.views.js';
import type { RefreshToken } from './refresh-token.entity.js';
import {
  hashRefreshToken,
  PostgresRefreshTokenStore,
} from './refresh-token.store.js';
import { sessionEnded } from './session-ended.js';
import { generationClaims, isCurrentGeneration } from './session-generation.js';

export interface NewAccount {
  /** Normalized: trimmed, lower-cased. */
  email: string;
  username: string;
  passwordHash: string;
  locale: Locale;
  emailVerifiedAt: Date | null;
}

@Injectable()
export class AuthService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly actors: ActorsService,
    private readonly users: UsersService,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly appSignIns: AppSignIns,
    private readonly store: PostgresRefreshTokenStore,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
    private readonly i18n: I18nContext,
    private readonly profiles: ProfilesService,
  ) {}

  /** Creates the person, its keys and the account in one transaction, and signs in. */
  async register(
    input: RegisterInput,
    client: RefreshToken['client'] = 'web',
  ): Promise<TokenPair> {
    // Both CPU-heavy: side by side, before the transaction.
    const [passwordHash, keys] = await Promise.all([
      this.hasher.hash(input.password),
      generateActorKeys(),
    ]);
    return this.createAccount(
      {
        email: input.email,
        username: input.username,
        passwordHash,
        // Unset: the request's language (Accept-Language, else DEFAULT_LOCALE).
        locale: this.localeOf(input),
        emailVerifiedAt: null,
      },
      keys,
      client,
    );
  }

  /** The account language: the one asked for, else the request's. */
  localeOf(input: Pick<RegisterInput, 'locale'>): Locale {
    return input.locale ?? (this.i18n.locale as Locale);
  }

  /**
   * The person, its keys, profile and account in one transaction, then a
   * sign-in: what sign-up does at once, or once its emailed code is back.
   */
  async createAccount(
    input: NewAccount,
    given?: Awaited<ReturnType<typeof generateActorKeys>>,
    client: RefreshToken['client'] = 'web',
  ): Promise<TokenPair> {
    // CPU-heavy: done before the transaction, so it doesn't hold a connection.
    const keys = given ?? (await generateActorKeys());
    const { user, actor } = await this.db.transaction(async (manager) => {
      const actor = await this.actors.createLocal(
        { type: 'person', name: input.username },
        { manager, keys },
      );
      const user = await this.users.create(
        {
          actorId: actor.id,
          email: input.email,
          passwordHash: input.passwordHash,
          locale: input.locale,
          emailVerifiedAt: input.emailVerifiedAt,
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
    return this.signIn(user, client);
  }

  /**
   * An unknown email and a wrong password get the same answer, in the same
   * time: the hash is checked (against a dummy) before anything is decided.
   */
  async login(
    { email, password }: LoginInput,
    client: RefreshToken['client'] = 'web',
  ): Promise<TokenPair> {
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
    // Read again: a block or a ban may have come while the password was
    // checked. A later one raises the generation the tokens carry, which
    // ends them.
    const user = await this.users.findById(found.user.id);
    if (!user) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'errors.auth.invalidCredentials',
      );
    }
    if (user.disabledAt) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'ACCOUNT_DISABLED',
        'errors.auth.accountDisabled',
      );
    }
    // Told only now, to whoever knows the password: the reason is the person's.
    const { blockedUntil, blockReason } = user;
    if (isBlocked(user, this.clock.now()) && blockedUntil && blockReason) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'ACCOUNT_BLOCKED',
        'errors.auth.accountBlocked',
        undefined,
        undefined,
        { block: { until: blockedUntil.toISOString(), reason: blockReason } },
      );
    }
    if (this.hasher.needsRehash(found.passwordHash)) {
      await this.users.updatePasswordHash(
        user.id,
        await this.hasher.hash(password),
      );
    }
    return this.signIn(user, client);
  }

  /** A new sign-in: the web app's and the phone app's go by different rules. */
  private signIn(
    user: User,
    client: RefreshToken['client'],
  ): Promise<TokenPair> {
    if (client === 'app') return this.appSignIns.issue(user);
    return this.tokens.issue(user.id, {
      method: 'pwd',
      claims: generationClaims(user),
    });
  }

  /**
   * Spends the web app's refresh token for a new pair. A reused token
   * revokes its family; a token of a disabled or deleted account, or of a
   * sign-in a block or ban ended (an older `gen`), is refused unspent.
   */
  async refresh(token: string | undefined): Promise<TokenPair> {
    if (!token) throw sessionEnded();
    try {
      return await this.tokens.refresh(token, {
        claims: async (claims, userId) => {
          const user = await this.users.findActiveById(userId);
          if (!user || !isCurrentGeneration(claims, user))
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
