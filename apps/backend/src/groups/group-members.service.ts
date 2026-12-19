import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthorizationService } from '@nestjs/authorization';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  type EntityManager,
  type QueryDeepPartialEntity,
  Repository,
} from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { type ActivityEvent, ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { isUniqueViolation } from '../common/database-errors.js';
import { newId } from '../common/ids.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { Viewer } from '../common/viewer.js';
import type { User } from '../users/user.entity.js';
import { lockGroup } from './group-lock.js';
import { GROUP_EVENTS, type GroupEvent } from './group.events.js';
import { GroupMember } from './group-member.entity.js';
import { atLeast, type GroupRole, type MemberStatus } from './group-options.js';
import { Group } from './group.entity.js';
import { GroupPolicy } from './group.policy.js';
import type {
  InviteInput,
  MembersQuery,
  UpdateMemberInput,
} from './group.schemas.js';
import type { MemberPage, MemberView, MembershipView } from './group.views.js';
import { GroupsService, membershipView } from './groups.service.js';

const memberNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'MEMBER_NOT_FOUND',
    'errors.groups.memberNotFound',
  );

const statusConflict = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'MEMBER_STATUS_CONFLICT',
    'errors.groups.statusConflict',
  );

/** Whether the row (null: none) lets its member moderate (`GroupPolicy.moderate`). */
const moderates = (row: GroupMember | null | undefined): boolean =>
  row?.status === 'active' && atLeast(row.role, 'moderator');

/** Joining, leaving, and what moderators and admins do with members. */
@Injectable()
export class GroupMembersService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(GroupMember)
    private readonly members: Repository<GroupMember>,
    private readonly groups: GroupsService,
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly urls: InstanceUrls,
    private readonly authorization: AuthorizationService,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * As the group's join policy says: open, a member at once; request, a
   * request; invite, only with an invitation, which joining accepts. Joining
   * again changes nothing; a ban is a 403.
   */
  async join(user: Viewer, name: string): Promise<MembershipView> {
    const { actor } = await this.groups.find(name);
    const { row, event } = await this.inGroup(actor, async (manager, group) => {
      const own = { groupActorId: actor.id, memberActorId: user.actorId };
      const existing = await manager.findOneBy(GroupMember, own);
      if (existing?.status === 'banned') {
        throw new AppException(
          HttpStatus.FORBIDDEN,
          'BANNED_FROM_GROUP',
          'errors.groups.banned',
        );
      }
      if (existing) {
        // Active stays active; a request waits, unless the group opened since.
        const accepts =
          existing.status === 'invited' ||
          (existing.status === 'pending' && group.joinPolicy === 'open');
        if (!accepts) return { row: existing, event: null };
        await manager.update(
          GroupMember,
          { id: existing.id },
          { status: 'active', joinedAt: () => 'now()' },
        );
        return {
          row: await manager.findOneByOrFail(GroupMember, { id: existing.id }),
          event: 'group.joined' as const,
        };
      }
      if (group.joinPolicy === 'invite') {
        throw new AppException(
          HttpStatus.FORBIDDEN,
          'INVITE_ONLY',
          'errors.groups.inviteOnly',
        );
      }
      const open = group.joinPolicy === 'open';
      const id = newId();
      await manager.insert(GroupMember, {
        id,
        ...own,
        role: 'member',
        status: open ? 'active' : 'pending',
        joinedAt: open ? () => 'now()' : null,
      });
      return {
        row: await manager.findOneByOrFail(GroupMember, { id }),
        event: open
          ? ('group.joined' as const)
          : ('group.join_requested' as const),
      };
    });
    if (event) this.record(event, user, actor.id);
    if (event === 'group.join_requested') {
      this.emit(GROUP_EVENTS.joinRequested, {
        groupId: actor.id,
        membershipId: row.id,
        actorId: user.actorId,
        memberActorId: user.actorId,
      });
    }
    return membershipView(row);
  }

  /**
   * Leaves the group, takes back a request, or turns down an invitation.
   * The last owner can't leave: they make someone else owner first.
   */
  async leave(
    user: Viewer,
    name: string,
    expect?: 'active' | 'pending' | 'invited',
  ): Promise<void> {
    const { actor } = await this.groups.find(name);
    const left = await this.inGroup(actor, async (manager) => {
      const row = await manager.findOneBy(GroupMember, {
        groupActorId: actor.id,
        memberActorId: user.actorId,
      });
      // A ban isn't a membership to leave: it stays.
      if (!row || row.status === 'banned') {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_A_MEMBER',
          'errors.groups.notAMember',
        );
      }
      // The user chose from what they saw: a request approved meanwhile isn't left.
      if (expect && row.status !== expect) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'MEMBERSHIP_CHANGED',
          'errors.groups.membershipChanged',
        );
      }
      if (row.status === 'active' && row.role === 'owner') {
        await this.keepAnOwner(manager, actor.id);
      }
      await manager.delete(GroupMember, { id: row.id });
      return row;
    });
    this.record('group.left', user, actor.id);
    this.emitWithdrawn(left, user.actorId);
    this.emitAccessChanged(left, null, user.actorId);
  }

  /**
   * Members in the order they came. Anyone signed in sees the active ones;
   * requests, invitations and bans are for moderators and up.
   */
  async list(
    name: string,
    viewer: Viewer,
    { status, cursor, limit }: MembersQuery,
  ): Promise<MemberPage> {
    const { actor, group } = await this.groups.find(name);
    if (status !== 'active') {
      const role = await this.groups.roleOf(actor.id, viewer.actorId);
      await this.authorization.authorize(GroupPolicy, 'moderate', viewer, role);
    } else if (group.membersHidden) {
      const role = await this.groups.roleOf(actor.id, viewer.actorId);
      await this.mustSeeMembers(viewer, role, group);
    }
    const builder = this.members
      .createQueryBuilder('m')
      .where('m.groupActorId = :group', { group: actor.id })
      .andWhere('m.status = :status', { status });
    if (cursor) builder.andWhere('m.id > :cursor', { cursor });
    // One extra row says whether there is a next page.
    const rows = await builder
      .orderBy('m.id', 'ASC')
      .limit(limit + 1)
      .getMany();
    const page = rows.slice(0, limit);
    return {
      items: await this.views(page),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  /**
   * Invites a local person; they join by accepting (`join`). Anyone already
   * in touch with the group (a member, a request, an invitation, a ban) is a 409.
   */
  async invite(
    user: User,
    name: string,
    { handle }: InviteInput,
  ): Promise<MemberView> {
    const { actor } = await this.groups.find(name);
    const person = await this.person(handle);
    if (!person) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'PROFILE_NOT_FOUND',
        'errors.profiles.notFound',
      );
    }
    const row = await this.inGroup(actor, async (manager) => {
      const role = await this.groups.roleOf(actor.id, user.actorId, manager);
      await this.authorization.authorize(GroupPolicy, 'moderate', user, role);
      const id = newId();
      try {
        await manager.insert(GroupMember, {
          id,
          groupActorId: actor.id,
          memberActorId: person.id,
          role: 'member',
          status: 'invited',
          joinedAt: null,
        });
      } catch (error) {
        if (
          isUniqueViolation(
            error,
            'group_members_group_actor_id_member_actor_id_key',
          )
        ) {
          throw new AppException(
            HttpStatus.CONFLICT,
            'MEMBERSHIP_EXISTS',
            'errors.groups.membershipExists',
          );
        }
        throw error;
      }
      return manager.findOneByOrFail(GroupMember, { id });
    });
    this.record('group.member_invited', user, actor.id, person.id);
    this.emit(GROUP_EVENTS.invited, {
      groupId: actor.id,
      membershipId: row.id,
      actorId: user.actorId,
      memberActorId: person.id,
    });
    const [view] = await this.views([row]);
    return view;
  }

  /**
   * Approves a request (`status: active`), bans (`status: banned`), or gives
   * an active member another role. A ban takes the role away.
   */
  async update(
    user: User,
    name: string,
    memberName: string,
    input: UpdateMemberInput,
  ): Promise<MemberView> {
    const { actor } = await this.groups.find(name);
    const person = await this.person(memberName);
    if (!person) throw memberNotFound();
    const events: ActivityEvent[] = [];
    let before: GroupMember | undefined;
    const row = await this.inGroup(actor, async (manager, group) => {
      const role = await this.groups.roleOf(actor.id, user.actorId, manager);
      // Someone else's membership, in a group that hides its members, is
      // for those who may see them: not even whether there is one.
      if (person.id !== user.actorId) {
        await this.mustSeeMembers(user, role, group);
      }
      let target = await this.target(manager, actor.id, person.id);
      before = target;
      // Requests, invitations and bans are for moderators, as in `list`: even
      // a change that changes nothing, or a 409, would show one.
      if (target.status !== 'active') {
        await this.authorization.authorize(GroupPolicy, 'moderate', user, role);
      }
      const set = async (changes: QueryDeepPartialEntity<GroupMember>) => {
        await manager.update(GroupMember, { id: target.id }, changes);
        target = await manager.findOneByOrFail(GroupMember, { id: target.id });
      };

      if (input.status === 'banned' && target.status !== 'banned') {
        await this.authorization.authorize(
          GroupPolicy,
          'ban',
          user,
          role,
          target,
        );
        await set({ status: 'banned', role: 'member' });
        events.push('group.member_banned');
      } else if (input.status === 'active' && target.status !== 'active') {
        // Only a request is approved: an invitation waits for its invitee, a ban is lifted by removing it.
        if (target.status !== 'pending') throw statusConflict();
        await set({ status: 'active', joinedAt: () => 'now()' });
        events.push('group.member_approved');
      }

      if (input.role && input.role !== target.role) {
        if (target.status !== 'active') throw statusConflict();
        await this.authorization.authorize(
          GroupPolicy,
          'setRole',
          user,
          role,
          target,
          input.role,
        );
        if (target.role === 'owner') await this.keepAnOwner(manager, actor.id);
        await set({ role: input.role });
        events.push('group.member_role_changed');
      }
      return target;
    });
    for (const event of events) this.record(event, user, actor.id, person.id);
    if (events.includes('group.member_approved')) {
      this.emit(GROUP_EVENTS.approved, {
        groupId: actor.id,
        membershipId: row.id,
        actorId: user.actorId,
        memberActorId: person.id,
      });
    }
    if (before && events.includes('group.member_banned'))
      this.emitWithdrawn(before, user.actorId);
    if (before) this.emitAccessChanged(before, row, user.actorId);
    const [view] = await this.views([row]);
    return view;
  }

  /**
   * Removes someone's row: kicks a member (they may join again), refuses a
   * request, takes back an invitation, or lifts a ban. `expect` is the
   * status the moderator saw: a row that has another now (a member banned
   * meanwhile, a ban lifted and the person back) stays, a 409.
   */
  async remove(
    user: User,
    name: string,
    memberName: string,
    expect?: MemberStatus,
  ): Promise<void> {
    const { actor } = await this.groups.find(name);
    const person = await this.person(memberName);
    if (!person) throw memberNotFound();
    const removed = await this.inGroup(actor, async (manager, group) => {
      const role = await this.groups.roleOf(actor.id, user.actorId, manager);
      if (person.id !== user.actorId) {
        await this.mustSeeMembers(user, role, group);
      }
      const target = await this.target(manager, actor.id, person.id);
      await this.authorization.authorize(
        GroupPolicy,
        'remove',
        user,
        role,
        target,
      );
      if (expect && target.status !== expect) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'MEMBERSHIP_CHANGED',
          'errors.groups.memberChanged',
        );
      }
      await manager.delete(GroupMember, { id: target.id });
      return target;
    });
    this.record('group.member_removed', user, actor.id, person.id);
    this.emitWithdrawn(removed, user.actorId);
    this.emitAccessChanged(removed, null, user.actorId);
  }

  /** 403 MEMBERS_HIDDEN unless `user` may see who is in `group`. */
  private async mustSeeMembers(
    user: Viewer,
    role: GroupRole | null,
    group: Group,
  ): Promise<void> {
    if (
      !(await this.authorization.can(
        GroupPolicy,
        'seeMembers',
        user,
        role,
        group,
      ))
    ) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'MEMBERS_HIDDEN',
        'errors.groups.membersHidden',
      );
    }
  }

  /** Runs `work` in a transaction holding the group's lock (`lockGroup`). */
  private inGroup<T>(
    actor: Actor,
    work: (manager: EntityManager, group: Group) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (manager) => {
      const group = await lockGroup(manager, actor.id);
      if (!group) throw new Error(`Group ${actor.id} has no settings row`);
      return work(manager, group);
    });
  }

  /** 409 unless another active owner stays: under the group's lock. */
  private async keepAnOwner(
    manager: EntityManager,
    groupActorId: string,
  ): Promise<void> {
    const owners = await manager.countBy(GroupMember, {
      groupActorId,
      role: 'owner',
      status: 'active',
    });
    if (owners <= 1) {
      throw new AppException(
        HttpStatus.CONFLICT,
        'LAST_OWNER',
        'errors.groups.lastOwner',
      );
    }
  }

  private async target(
    manager: EntityManager,
    groupActorId: string,
    memberActorId: string,
  ): Promise<GroupMember> {
    const row = await manager.findOneBy(GroupMember, {
      groupActorId,
      memberActorId,
    });
    if (!row) throw memberNotFound();
    return row;
  }

  /** A local person by name or handle. (Remote members come with federation.) */
  private async person(handle: string): Promise<Actor | null> {
    const local = this.urls.localName(handle);
    const actor = local ? await this.actors.findLocal(local) : null;
    return actor?.type === 'person' ? actor : null;
  }

  private async views(rows: GroupMember[]): Promise<MemberView[]> {
    const actors = await this.profiles.summaries(
      rows.map((row) => row.memberActorId),
    );
    return rows.map((row) => ({
      actor: actors.get(row.memberActorId)!,
      role: row.role,
      status: row.status,
      joinedAt: row.joinedAt,
    }));
  }

  /** A request or an invitation (`row` as it was) that ended without joining. */
  private emitWithdrawn(row: GroupMember, actorId: string): void {
    if (row.status !== 'pending' && row.status !== 'invited') return;
    this.emit(GROUP_EVENTS.withdrawn, {
      groupId: row.groupActorId,
      membershipId: row.id,
      actorId,
      memberActorId: row.memberActorId,
    });
  }

  /**
   * The member started or stopped moderating (`before`, `after`: their row;
   * null, gone). Notifications show requests to join only to who moderates,
   * so their bell counts again. Apart from `withdrawn`: the request stands.
   */
  private emitAccessChanged(
    before: GroupMember,
    after: GroupMember | null,
    actorId: string,
  ): void {
    if (moderates(before) === moderates(after)) return;
    this.emit(GROUP_EVENTS.accessChanged, {
      groupId: before.groupActorId,
      membershipId: before.id,
      actorId,
      memberActorId: before.memberActorId,
    });
  }

  /** After the change is committed; listeners run on their own (notifications). */
  private emit(
    name: (typeof GROUP_EVENTS)[keyof typeof GROUP_EVENTS],
    event: GroupEvent,
  ): void {
    this.events.emit(name, event);
  }

  private record(
    event: ActivityEvent,
    user: Viewer,
    groupId: string,
    targetActorId?: string,
  ): void {
    this.activity.record(event, {
      userId: user.id ?? undefined,
      actorId: user.actorId,
      groupId,
      targetActorId,
    });
  }
}
