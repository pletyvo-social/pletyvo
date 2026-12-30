import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  AuthenticationStorage,
  type RefreshTokenRecord,
  type RefreshTokenStore,
} from '@nestjs/authentication';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { RefreshToken } from './refresh-token.entity.js';

interface TokenRow {
  token_hash: string;
  family_id: string;
  user_id: string;
  created_at: Date;
  expires_at: Date;
  family_expires_at: Date;
  used_at: Date | null;
  claims: Record<string, unknown> | null;
}

/** An active sign-in: a family with a live token, not revoked. */
export interface RefreshTokenFamily {
  familyId: string;
  createdAt: Date;
  lastRotatedAt: Date;
  expiresAt: Date;
}

/** How `TokenService` keys a refresh token: SHA-256, base64url. */
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

/**
 * `TokenService`'s refresh tokens in PostgreSQL (`refresh_tokens`,
 * `refresh_token_family_revocations`). Rotation is safe under concurrency:
 * `markRefreshTokenUsed()` is one conditional UPDATE, so of two requests
 * with the same token exactly one wins. Times always come from the caller
 * (TokenService's clock), never from `now()`.
 */
@Injectable()
export class PostgresRefreshTokenStore implements RefreshTokenStore {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ refreshTokens: this });
  }

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const [row] = await this.db.query<TokenRow[]>(
      `SELECT token_hash, family_id, user_id, created_at, expires_at, family_expires_at, used_at, claims
       FROM refresh_tokens WHERE token_hash = $1`,
      [id],
    );
    if (!row) return undefined;
    return {
      id: row.token_hash,
      familyId: row.family_id,
      userId: row.user_id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      familyExpiresAt: row.family_expires_at,
      ...(row.used_at && { usedAt: row.used_at }),
      ...(row.claims && { claims: row.claims }),
    };
  }

  /** `TokenService` saves the web app's; `AppSignIns` the phone app's, in its transaction. */
  async saveRefreshToken(
    record: RefreshTokenRecord,
    client: RefreshToken['client'] = 'web',
    db: Pick<EntityManager, 'query'> = this.db,
  ): Promise<void> {
    await db.query(
      `INSERT INTO refresh_tokens
         (token_hash, family_id, user_id, created_at, expires_at, family_expires_at, used_at, claims, client)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        record.id,
        record.familyId,
        record.userId,
        record.createdAt,
        record.expiresAt,
        record.familyExpiresAt,
        record.usedAt ?? null,
        record.claims ? JSON.stringify(record.claims) : null,
        client,
      ],
    );
  }

  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    // One conditional write: of concurrent calls, exactly one matches the row.
    const result = await this.db
      .createQueryBuilder()
      .update(RefreshToken)
      .set({ usedAt: at })
      .where('token_hash = :id AND used_at IS NULL', { id })
      .execute();
    return result.affected === 1;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.db.query(
      `INSERT INTO refresh_token_family_revocations (family_id, family_expires_at)
       SELECT $1, max(family_expires_at) FROM refresh_tokens WHERE family_id = $1
       ON CONFLICT (family_id) DO NOTHING`,
      [familyId],
    );
  }

  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    const [row] = await this.db.query<{ revoked: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM refresh_token_family_revocations WHERE family_id = $1) AS revoked`,
      [familyId],
    );
    return row.revoked;
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    await this.db.query(
      `INSERT INTO refresh_token_family_revocations (family_id, family_expires_at)
       SELECT family_id, max(family_expires_at) FROM refresh_tokens
       WHERE user_id = $1 GROUP BY family_id
       ON CONFLICT (family_id) DO NOTHING`,
      [userId],
    );
  }

  // ---- beyond the contract: sessions list and cleanup

  /** The user's sign-ins that can still refresh at `now`, most recently used first. */
  async listActiveFamilies(
    userId: string,
    now: Date,
  ): Promise<RefreshTokenFamily[]> {
    const rows = await this.db.query<
      {
        family_id: string;
        created_at: Date;
        last_rotated_at: Date;
        expires_at: Date;
      }[]
    >(
      // An app's sign-in outlives its first tokens, and says when it began.
      `SELECT t.family_id,
              coalesce(to_timestamp(min((t.claims->>'auth_time')::float8)), min(t.created_at)) AS created_at,
              max(t.created_at) AS last_rotated_at,
              max(t.family_expires_at) AS expires_at
       FROM refresh_tokens t
       WHERE t.user_id = $1 AND t.family_expires_at > $2
         AND NOT EXISTS (
           SELECT 1 FROM refresh_token_family_revocations r WHERE r.family_id = t.family_id
         )
       GROUP BY t.family_id
       HAVING bool_or(t.used_at IS NULL AND t.expires_at > $2)
       ORDER BY last_rotated_at DESC`,
      [userId, now],
    );
    return rows.map((row) => ({
      familyId: row.family_id,
      createdAt: row.created_at,
      lastRotatedAt: row.last_rotated_at,
      expiresAt: row.expires_at,
    }));
  }

  /** The family a refresh token belongs to, if it is the user's. */
  async familyOf(
    tokenHash: string,
    userId: string,
  ): Promise<string | undefined> {
    const [row] = await this.db.query<{ family_id: string }[]>(
      'SELECT family_id FROM refresh_tokens WHERE token_hash = $1 AND user_id = $2',
      [tokenHash, userId],
    );
    return row?.family_id;
  }

  /**
   * Whether a sign-in still goes on: not revoked, and it can still refresh
   * (an unspent token not past its own end nor the family's), as in
   * `listActiveFamilies()`. Rotation saves the next token before it spends
   * the last one, so a sign-in refreshing meanwhile is never between two.
   */
  async isFamilyActive(familyId: string, now: Date): Promise<boolean> {
    const [row] = await this.db.query<{ active: boolean }[]>(
      `SELECT EXISTS (
         SELECT 1 FROM refresh_tokens t
         WHERE t.family_id = $1 AND t.family_expires_at > $2
           AND t.used_at IS NULL AND t.expires_at > $2
           AND NOT EXISTS (
             SELECT 1 FROM refresh_token_family_revocations r WHERE r.family_id = t.family_id
           )
       ) AS active`,
      [familyId, now],
    );
    return row.active;
  }

  /**
   * Revokes one of the user's families. `false` when the user has no such
   * family (someone else's id included), or it is already revoked.
   */
  async revokeUserFamily(userId: string, familyId: string): Promise<boolean> {
    const rows = await this.db.query<unknown[]>(
      `INSERT INTO refresh_token_family_revocations (family_id, family_expires_at)
       SELECT family_id, max(family_expires_at) FROM refresh_tokens
       WHERE user_id = $1 AND family_id = $2 GROUP BY family_id
       ON CONFLICT (family_id) DO NOTHING
       RETURNING 1`,
      [userId, familyId],
    );
    return rows.length === 1;
  }

  /**
   * Deletes tokens and revocations of families that ended before `now`. A
   * refresh moves the end of an app's family, also one that was on its way
   * when the family was revoked: a revocation stays while a token does.
   */
  async deleteExpired(
    now: Date,
  ): Promise<{ tokens: number; revocations: number }> {
    const count = async (deletion: string) => {
      const [row] = await this.db.query<{ deleted: number }[]>(
        `WITH deleted AS (${deletion} RETURNING 1)
         SELECT count(*)::int AS deleted FROM deleted`,
        [now],
      );
      return row.deleted;
    };
    const tokens = await count(
      'DELETE FROM refresh_tokens WHERE family_expires_at < $1',
    );
    const revocations = await count(
      `DELETE FROM refresh_token_family_revocations r
       WHERE r.family_expires_at < $1
         AND NOT EXISTS (SELECT 1 FROM refresh_tokens t WHERE t.family_id = r.family_id)`,
    );
    return { tokens, revocations };
  }
}
