import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from '../users/user.entity.js';

/**
 * One refresh token of a family (one sign-in on one device). Only its
 * SHA-256 is stored. Times come from `TokenService`'s clock, not the
 * database's: no defaults here.
 */
@Entity('refresh_tokens')
@Check('refresh_tokens_client_check', `"client" IN ('web', 'app')`)
@Unique('refresh_tokens_token_hash_key', ['tokenHash'])
@Index('refresh_tokens_user_id_idx', ['userId'])
@Index('refresh_tokens_family_expires_at_idx', ['familyExpiresAt'])
@Index('refresh_tokens_family_id_idx', ['familyId'])
export class RefreshToken {
  @PrimaryGeneratedColumn('identity', {
    type: 'bigint',
    generatedIdentity: 'ALWAYS',
    primaryKeyConstraintName: 'refresh_tokens_pkey',
  })
  id: string;

  /** SHA-256 of the token, base64url. */
  @Column('text', { name: 'token_hash' })
  tokenHash: string;

  /** Whose sign-in it is: `TokenService` rotates the web app's, `AppSignIns` the phone app's. */
  @Column('text', { default: 'web' })
  client: 'web' | 'app';

  @Column('text', { name: 'family_id' })
  familyId: string;

  @Column('uuid', { name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'refresh_tokens_user_id_fkey',
  })
  user?: User;

  @Column('timestamptz', { name: 'created_at' })
  createdAt: Date;

  @Column('timestamptz', { name: 'expires_at' })
  expiresAt: Date;

  /** The end of the family, however often it rotates; an app's moves with every refresh. */
  @Column('timestamptz', { name: 'family_expires_at' })
  familyExpiresAt: Date;

  @Column('timestamptz', { name: 'used_at', nullable: true })
  usedAt: Date | null;

  /** Claims every token of the family carries (`amr`, `auth_time`): ids only, no personal data. */
  @Column('jsonb', { nullable: true })
  claims: Record<string, unknown> | null;
}

/**
 * A revoked family. Kept apart from the tokens, so that a revocation also
 * covers successors saved after it (a refresh that lost the race to a reuse).
 * `family_expires_at` is copied from the family's tokens, so the row is
 * cleaned up together with them.
 */
@Entity('refresh_token_family_revocations')
@Unique('refresh_token_family_revocations_family_id_key', ['familyId'])
export class RefreshTokenFamilyRevocation {
  @PrimaryGeneratedColumn('identity', {
    type: 'bigint',
    generatedIdentity: 'ALWAYS',
    primaryKeyConstraintName: 'refresh_token_family_revocations_pkey',
  })
  id: string;

  @Column('text', { name: 'family_id' })
  familyId: string;

  @Column('timestamptz', { name: 'family_expires_at', nullable: true })
  familyExpiresAt: Date | null;
}
