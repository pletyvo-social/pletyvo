import { createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtSigner, type TokenPair } from '@nestjs/authentication';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import { Clock } from '../common/clock.js';
import { durationMs } from '../config/duration.js';
import type { Env } from '../config/env.schema.js';
import { UsersService } from '../users/users.service.js';
import { accessTokenOptions } from './authentication.options.js';
import { RefreshToken } from './refresh-token.entity.js';
import {
  hashRefreshToken,
  PostgresRefreshTokenStore,
} from './refresh-token.store.js';
import { sessionEnded } from './session-ended.js';
import { generationClaims, isCurrentGeneration } from './session-generation.js';

type Account = { id: string; sessionGeneration: number };

/**
 * The phone app's sign-ins. They are families of single-use refresh tokens
 * in `refresh_tokens`, like the web's, so whatever ends a sign-in there
 * ends these too. Two things differ from `TokenService`:
 *
 * - A sign-in ends after APP_SIGN_IN_TTL without use, and has no other end.
 * - A phone often loses the answer to a refresh: a tunnel, an app the
 *   system puts to sleep. Its second try looks like a stolen token, which
 *   ends the sign-in. So the phone makes up a random number for each
 *   refresh, the attempt, and repeats it until an answer comes. The same
 *   attempt gets the same new token again while that one is unused. A
 *   spent token that comes in any other way still ends the sign-in.
 */
@Injectable()
export class AppSignIns {
  private readonly signer: JwtSigner;
  /** Seconds an access token lasts. */
  private readonly expiresIn: number;
  /** How long a sign-in lasts unused, in ms. */
  private readonly ttl: number;
  private readonly successorKey: Buffer;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly users: UsersService,
    private readonly store: PostgresRefreshTokenStore,
    private readonly activity: ActivityLog,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.signer = new JwtSigner(accessTokenOptions(config, clock));
    this.expiresIn = Math.floor(
      durationMs(config.get('ACCESS_TOKEN_TTL', { infer: true })) / 1000,
    );
    this.ttl = durationMs(config.get('APP_SIGN_IN_TTL', { infer: true }));
    this.successorKey = Buffer.from(
      hkdfSync(
        'sha256',
        config.get('JWT_ACCESS_KEY', { infer: true }),
        '',
        'pletyvo app refresh token',
        32,
      ),
    );
  }

  /** Signs the account in on a phone. */
  async issue(user: Account): Promise<TokenPair> {
    const now = this.clock.now();
    const familyId = randomBytes(16).toString('base64url');
    const refreshToken = randomBytes(32).toString('base64url');
    await this.save(this.db.manager, refreshToken, now, {
      familyId,
      userId: user.id,
      // When it began: its first tokens are deleted long before it ends.
      claims: { ...generationClaims(user), auth_time: Math.floor(now / 1000) },
    });
    this.activity.record('user.signed_in', {
      userId: user.id,
      sessionId: familyId,
    });
    return this.pair(refreshToken, user);
  }

  /**
   * Spends the refresh token for a new pair, or repeats the answer to the
   * same attempt. A token of a blocked, banned or deleted account, or of a
   * sign-in a block or ban ended, is refused unspent.
   */
  async refresh(input: {
    refreshToken: string;
    attempt: string;
  }): Promise<TokenPair> {
    const tokenHash = hashRefreshToken(input.refreshToken);
    const token = await this.db.manager.findOneBy(RefreshToken, {
      tokenHash,
      client: 'app',
    });
    if (!token) throw sessionEnded();
    const { userId, familyId, claims } = token;
    if (await this.store.isRefreshTokenFamilyRevoked(familyId))
      throw sessionEnded();
    const user = await this.users.findActiveById(userId);
    if (!user || !isCurrentGeneration(claims, user)) throw sessionEnded();

    const next = this.successorOf(input);
    const outcome = await this.db.transaction((manager) =>
      this.spend(manager, tokenHash, next),
    );
    if (outcome === 'reused') {
      await this.store.revokeRefreshTokenFamily(familyId);
      this.activity.record('session.reuse_detected', {
        userId,
        sessionId: familyId,
      });
    }
    if (outcome !== 'spent') throw sessionEnded();
    return this.pair(next, user);
  }

  /**
   * The token that follows `refreshToken` by this attempt. It is worked out
   * rather than made up, so a repeat gets the same one, in whatever order
   * its requests arrive, and nothing but hashes is stored. Without the
   * server's key and the spent token itself nobody can work it out.
   */
  private successorOf(input: {
    refreshToken: string;
    attempt: string;
  }): string {
    return createHmac('sha256', this.successorKey)
      .update(`${input.refreshToken}.${input.attempt}`)
      .digest('base64url');
  }

  /** `spent`: `next` is the phone's new token, saved now or by an earlier try. */
  private async spend(
    manager: EntityManager,
    tokenHash: string,
    next: string,
  ): Promise<'spent' | 'expired' | 'reused'> {
    // Locked: of two tries at once, the second one waits and finds it spent.
    const token = await manager.findOne(RefreshToken, {
      where: { tokenHash },
      lock: { mode: 'pessimistic_write' },
    });
    if (!token) return 'expired';
    const now = this.clock.now();
    if (token.usedAt) {
      const successor = await manager.findOneBy(RefreshToken, {
        tokenHash: hashRefreshToken(next),
      });
      if (!successor || successor.usedAt) return 'reused';
      return successor.expiresAt.getTime() > now ? 'spent' : 'expired';
    }
    if (token.expiresAt.getTime() <= now) return 'expired';
    const familyExpiresAt = await this.save(manager, next, now, token);
    // Kept as long as its successor: until then the phone may ask again.
    await manager.update(
      RefreshToken,
      { id: token.id },
      { usedAt: new Date(now), familyExpiresAt },
    );
    return 'spent';
  }

  /** Saves a token of the family, which now ends APP_SIGN_IN_TTL later. */
  private async save(
    manager: EntityManager,
    refreshToken: string,
    now: number,
    family: Pick<RefreshToken, 'familyId' | 'userId' | 'claims'>,
  ): Promise<Date> {
    const end = new Date(now + this.ttl);
    await this.store.saveRefreshToken(
      {
        id: hashRefreshToken(refreshToken),
        familyId: family.familyId,
        userId: family.userId,
        createdAt: new Date(now),
        expiresAt: end,
        familyExpiresAt: end,
        ...(family.claims && { claims: family.claims }),
      },
      'app',
      manager,
    );
    return end;
  }

  private pair(refreshToken: string, user: Account): TokenPair {
    return {
      accessToken: this.signer.sign({
        ...generationClaims(user),
        sub: user.id,
      }),
      expiresIn: this.expiresIn,
      refreshToken,
    };
  }
}
