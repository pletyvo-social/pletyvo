import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, Repository } from 'typeorm';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { isUniqueViolation } from '../common/database-errors.js';
import { newId } from '../common/ids.js';
import type { Locale } from '../i18n/locales.js';
import { activeAccountWhere } from './account-state.js';
import { User } from './user.entity.js';

export interface NewUser {
  actorId: string;
  /** Already normalized: trimmed, lower-cased. */
  email: string;
  passwordHash: string;
  locale: Locale;
  /** When the address was confirmed (a sign-up code); unset: it wasn't. */
  emailVerifiedAt?: Date | null;
}

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly clock: Clock,
  ) {}

  /** Inside the caller's transaction. A taken email is a 409. */
  async create(input: NewUser, manager: EntityManager): Promise<User> {
    const user = manager.create(User, {
      id: newId(),
      ...input,
      emailVerifiedAt: input.emailVerifiedAt ?? null,
      disabledAt: null,
      role: 'user',
      blockedUntil: null,
      blockReason: null,
    });
    try {
      await manager.insert(User, user);
    } catch (error) {
      if (isUniqueViolation(error, 'users_email_key')) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'EMAIL_TAKEN',
          'errors.auth.emailTaken',
        );
      }
      throw error;
    }
    delete user.passwordHash;
    return user;
  }

  /** Whether an account uses this (normalized) address. */
  isEmailTaken(email: string): Promise<boolean> {
    return this.users.existsBy({ email });
  }

  /** The account and its password hash, for sign-in only. */
  async findCredentials(
    email: string,
  ): Promise<{ user: User; passwordHash: string } | null> {
    const user = await this.users
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.email = :email', { email })
      .getOne();
    if (!user?.passwordHash) return null;
    const { passwordHash } = user;
    delete user.passwordHash;
    return { user, passwordHash };
  }

  findById(id: string): Promise<User | null> {
    return this.users.findOneBy({ id });
  }

  /**
   * The account, unless it is banned or blocked: what authentication loads
   * on every request (and every refresh), with its actor.
   */
  findActiveById(id: string): Promise<User | null> {
    return this.users.findOne({
      where: activeAccountWhere(new Date(this.clock.now()), { id }),
      relations: { actor: true },
    });
  }

  /**
   * Whether a sign-in of `generation` still holds: the account is active,
   * and no block or ban raised its generation since.
   */
  async isSessionCurrent(id: string, generation: number): Promise<boolean> {
    const user = await this.findActiveById(id);
    return user?.sessionGeneration === generation;
  }

  async updatePasswordHash(id: string, passwordHash: string): Promise<void> {
    await this.users.update({ id }, { passwordHash });
  }
}
