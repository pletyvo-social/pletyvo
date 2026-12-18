import { HttpStatus, Injectable } from '@nestjs/common';
import { TokenService } from '@nestjs/authentication';
import { I18nService } from '@nestjs/i18n';
import { InjectDataSource } from '@nestjs/typeorm';
import { Brackets, DataSource, type EntityManager } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import { newId } from '../common/ids.js';
import { likePattern } from '../common/like-pattern.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { isBlocked } from '../users/account-state.js';
import { User } from '../users/user.entity.js';
import {
  ModerationAction,
  type ModerationActionType,
} from './moderation-action.entity.js';
import {
  BLOCK_MAX_DAYS,
  type BlockInput,
  type ModeratedUsersQuery,
} from './moderation.schemas.js';
import type { ModeratedUser, ModeratedUserPage } from './moderation.views.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** What one change did: nothing (it was so already), or this. */
type Change = {
  action: ModerationActionType;
  event: ActivityEvent;
  /** The new state of the account. */
  user?: Partial<Pick<User, 'blockedUntil' | 'blockReason' | 'disabledAt'>>;
  verified?: boolean;
  reason?: string;
  endsAt?: Date;
  /**
   * The person loses every sign-in and open stream: their session
   * generation goes up with the change, which ends every token issued
   * before, lifted or not.
   */
  signOut?: boolean;
} | null;

/**
 * What this server's administrators do to its people. Each change and its
 * `moderation_actions` row are one transaction; repeating what is already
 * so changes nothing and logs nothing. Administrators can't act on
 * administrators, themselves included.
 */
@Injectable()
export class ModerationService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly profiles: ProfilesService,
    private readonly tokens: TokenService,
    private readonly notifications: NotificationsService,
    private readonly clock: Clock,
    private readonly activity: ActivityLog,
    private readonly i18n: I18nService,
  ) {}

  /** The server's people, newest first. */
  async list({
    q,
    filter,
    cursor,
    limit,
  }: ModeratedUsersQuery): Promise<ModeratedUserPage> {
    const query = this.db
      .getRepository(User)
      .createQueryBuilder('account')
      .innerJoinAndSelect('account.actor', 'actor')
      .orderBy('account.id', 'DESC')
      .take(limit + 1);
    if (cursor) query.andWhere('account.id < :cursor', { cursor });
    if (q) {
      query.andWhere(
        new Brackets((where) =>
          where
            .where('actor.username ILIKE :pattern')
            .orWhere('actor.displayName ILIKE :pattern'),
        ),
        { pattern: likePattern(q) },
      );
    }
    // One time for the filter and the rows: a block ending meanwhile still
    // shows under Blocked, with its end.
    const now = this.clock.now();
    if (filter === 'blocked') {
      query.andWhere('account.blockedUntil > :now', { now: new Date(now) });
    } else if (filter === 'banned') {
      query.andWhere('account.disabledAt IS NOT NULL');
    } else if (filter === 'verified') {
      query.andWhere('actor.verified');
    } else if (filter === 'admins') {
      query.andWhere(`account.role = 'admin'`);
    }
    const rows = await query.getMany();
    const page = rows.slice(0, limit);
    return {
      items: await this.views(page, now),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  /** Blocks the person until `until`, or changes their block. */
  block(admin: User, username: string, input: BlockInput): Promise<ModeratedUser> {
    const until = new Date(input.until);
    return this.change(admin, username, { restricts: true }, (user, _, now) => {
      // Against the time once the account is locked: waiting for the lock
      // can't let an end through that has passed meanwhile.
      if (until.getTime() <= now) this.invalidUntil('validation.block.untilPast');
      if (until.getTime() > now + BLOCK_MAX_DAYS * DAY_MS)
        this.invalidUntil('validation.block.untilTooFar');
      if (user.disabledAt) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'USER_BANNED',
          'errors.moderation.userBanned',
        );
      }
      const blocked = isBlocked(user, now);
      if (
        blocked &&
        user.blockedUntil?.getTime() === until.getTime() &&
        user.blockReason === input.reason
      )
        return null;
      return {
        action: 'block',
        event: blocked ? 'moderation.block_changed' : 'moderation.blocked',
        user: { blockedUntil: until, blockReason: input.reason },
        reason: input.reason,
        endsAt: until,
        signOut: true,
      };
    });
  }

  /** Lifts a block in force; one that has ended is left as it is. */
  unblock(admin: User, username: string): Promise<ModeratedUser> {
    return this.change(admin, username, {}, (user, _, now) =>
      isBlocked(user, now)
        ? {
            action: 'unblock',
            event: 'moderation.unblocked',
            user: { blockedUntil: null, blockReason: null },
          }
        : null,
    );
  }

  /** Bans the person (and drops a block: the ban covers it). */
  ban(admin: User, username: string): Promise<ModeratedUser> {
    return this.change(admin, username, { restricts: true }, (user, _, now) =>
      user.disabledAt
        ? null
        : {
            action: 'ban',
            event: 'moderation.banned',
            user: {
              disabledAt: new Date(now),
              blockedUntil: null,
              blockReason: null,
            },
            signOut: true,
          },
    );
  }

  unban(admin: User, username: string): Promise<ModeratedUser> {
    return this.change(admin, username, {}, (user) =>
      user.disabledAt
        ? {
            action: 'unban',
            event: 'moderation.unbanned',
            user: { disabledAt: null },
          }
        : null,
    );
  }

  /** Gives the verification mark, or takes it back. */
  setVerified(
    admin: User,
    username: string,
    verified: boolean,
  ): Promise<ModeratedUser> {
    return this.change(admin, username, {}, (_, actor) =>
      actor.verified === verified
        ? null
        : verified
          ? { action: 'verify', event: 'moderation.verified', verified }
          : { action: 'unverify', event: 'moderation.unverified', verified },
    );
  }

  /**
   * Locks the person's account and actor, decides with `decide` (given the
   * time then), and writes the change with its log row in one transaction;
   * then signs them out if it says so. `restricts`: a block or a ban, which,
   * when it is so already, signs them out again: a sign-out cut short (Redis
   * or the database gone in between) finishes when the administrator
   * repeats the action.
   */
  private async change(
    admin: User,
    username: string,
    { restricts = false }: { restricts?: boolean },
    decide: (user: User, actor: Actor, now: number) => Change,
  ): Promise<ModeratedUser> {
    const { user, change } = await this.db.transaction(async (manager) => {
      const user = await this.lockTarget(manager, username);
      const actor = user.actor!;
      const change = decide(user, actor, this.clock.now());
      if (change) {
        const update = {
          ...change.user,
          // The account is locked: no other change raises it meanwhile.
          ...(change.signOut && {
            sessionGeneration: user.sessionGeneration + 1,
          }),
        };
        if (Object.keys(update).length > 0) {
          await manager.update(User, { id: user.id }, update);
          Object.assign(user, update);
        }
        if (change.verified !== undefined) {
          await manager.update(Actor, { id: actor.id }, { verified: change.verified });
          actor.verified = change.verified;
        }
        await manager.insert(ModerationAction, {
          id: newId(),
          action: change.action,
          targetActorId: actor.id,
          moderatorActorId: admin.actorId,
          reason: change.reason ?? null,
          endsAt: change.endsAt ?? null,
        });
      }
      return { user, change };
    });
    if (change) {
      this.activity.record(change.event, {
        userId: admin.id,
        actorId: admin.actorId,
        targetActorId: user.actorId,
      });
    }
    if (change ? change.signOut : restricts) await this.signOut(user);
    const [view] = await this.views([user], this.clock.now());
    return view;
  }

  /**
   * Ends what is left of the person's sign-ins: their refresh tokens (which
   * their older generation refuses already, but would still be listed) and
   * their open streams. Each is done even if the other fails.
   */
  private async signOut(user: User): Promise<void> {
    await Promise.all([
      this.tokens.revokeAll(user.id),
      this.notifications.endStreams(user.id, user.sessionGeneration),
    ]);
  }

  /** The local person's account, locked for the change; 404 and 403 as documented. */
  private async lockTarget(
    manager: EntityManager,
    username: string,
  ): Promise<User> {
    const user = await manager
      .getRepository(User)
      .createQueryBuilder('account')
      .innerJoinAndSelect('account.actor', 'actor')
      // Written like actors_username_domain_key, so the index serves it.
      .where('lower(actor.username) = lower(:username)', { username })
      .andWhere(`coalesce(actor.domain, '') = ''`)
      .andWhere(`actor.type = 'person'`)
      // The actor too: a verification changes it alone, and a decision on
      // a row read before another one's commit would be stale.
      .setLock('pessimistic_write', undefined, ['account', 'actor'])
      .getOne();
    if (!user) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'USER_NOT_FOUND',
        'errors.moderation.userNotFound',
      );
    }
    if (user.role === 'admin') {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'TARGET_IS_ADMIN',
        'errors.moderation.targetIsAdmin',
      );
    }
    return user;
  }

  /** `until` out of bounds: a 400 like the validation pipe's, on that field. */
  private invalidUntil(
    key: 'validation.block.untilPast' | 'validation.block.untilTooFar',
  ): never {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_FAILED',
      'errors.validation.failed',
      undefined,
      [{ path: 'until', message: this.i18n.translate(key) }],
    );
  }

  /** The rows as of `now`: a block that has ended shows as none. */
  private async views(users: User[], now: number): Promise<ModeratedUser[]> {
    const summaries = await this.profiles.summaries(
      users.map((user) => user.actorId),
    );
    return users.flatMap((user) => {
      const actor = summaries.get(user.actorId);
      if (!actor) return [];
      const blocked = isBlocked(user, now);
      return [
        {
          actor,
          role: user.role,
          // The stored mark: the summary hides a banned person's from everyone else.
          verified: user.actor!.verified,
          blockedUntil: blocked ? user.blockedUntil : null,
          blockReason: blocked ? user.blockReason : null,
          banned: user.disabledAt !== null,
          createdAt: user.createdAt,
        },
      ];
    });
  }
}
