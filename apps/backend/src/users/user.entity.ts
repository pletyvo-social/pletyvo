import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import type { Locale } from '../i18n/locales.js';
import type { ColorScheme } from './color-schemes.js';
import type { UserRole } from './user-role.js';

/**
 * A local account: how a person signs in. Its public side is its actor
 * (`type = 'person'`), 1:1. The email lives only here: it never goes into
 * another user's API response or into federation.
 */
@Entity('users')
@Check('users_email_check', `"email" = lower("email")`)
@Check('users_locale_check', `"locale" IN ('en', 'uk')`)
@Check('users_color_scheme_check', `"color_scheme" IN ('zatyshok', 'zharyna')`)
@Check('users_role_check', `"role" IN ('user', 'admin')`)
@Check(
  'users_block_check',
  `("blocked_until" IS NULL) = ("block_reason" IS NULL) AND ("block_reason" IS NULL OR char_length("block_reason") BETWEEN 1 AND 500)`,
)
@Unique('users_email_key', ['email'])
@Unique('users_actor_id_key', ['actorId'])
export class User {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'users_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('uuid', { name: 'actor_id' })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'users_actor_id_fkey',
  })
  actor?: Actor;

  /** Trimmed and lower-cased. */
  @Column('text')
  email: string;

  /** Not selected unless asked for: `UsersService.findCredentials()`. */
  @Column('text', { name: 'password_hash', select: false })
  passwordHash?: string;

  @Column('timestamptz', { name: 'email_verified_at', nullable: true })
  emailVerifiedAt: Date | null;

  @Column('text')
  locale: Locale;

  /** The web app's colour scheme (`COLOR_SCHEMES`), the same on every device. */
  @Column('text', { name: 'color_scheme', default: 'zatyshok' })
  colorScheme: ColorScheme;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /**
   * Set: the account can't sign in, and its tokens stop working. An
   * administrator's ban.
   */
  @Column('timestamptz', { name: 'disabled_at', nullable: true })
  disabledAt: Date | null;

  /** `admin`: one of this server's administrators. */
  @Column('text', { default: 'user' })
  role: UserRole;

  /**
   * Blocked by an administrator until then: no sign-in, no tokens. Past, it
   * is over (and stays until the next moderation action).
   */
  @Column('timestamptz', { name: 'blocked_until', nullable: true })
  blockedUntil: Date | null;

  /** The administrator's reason, shown to the person at sign-in; set with `blockedUntil`. */
  @Column('text', { name: 'block_reason', nullable: true })
  blockReason: string | null;

  /**
   * Raised by a block or a ban: tokens carry the generation they were
   * issued under (`gen`), and older ones are refused, lifted or not.
   */
  @Column('integer', { name: 'session_generation', default: 0 })
  sessionGeneration: number;
}
