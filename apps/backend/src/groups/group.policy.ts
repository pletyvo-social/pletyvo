import { Policy } from '@nestjs/authorization';
import type { Viewer } from '../common/viewer.js';
import {
  atLeast,
  type GroupRole,
  type MemberStatus,
  rankOf,
} from './group-options.js';

/** The membership being acted on. */
interface Target {
  memberActorId: string;
  role: GroupRole;
  status: MemberStatus;
}

/**
 * Who may run a group and its membership. `role` is always the user's own
 * role in the group as an active member, null when they aren't one.
 *
 * Nobody acts on someone of their own rank or higher, so an owner can't be
 * removed, banned or demoted by anyone but themselves.
 */
@Policy()
export class GroupPolicy {
  /** Name, description, topics, policies and look: admins and owners. */
  edit(_user: Viewer, role: GroupRole | null): boolean {
    return atLeast(role, 'admin');
  }

  /** Approving requests, inviting, and seeing requests, invitations and bans. */
  moderate(_user: Viewer, role: GroupRole | null): boolean {
    return atLeast(role, 'moderator');
  }

  /**
   * Seeing who is in the group: anyone signed in, or, when the group hides
   * its members, its moderators and up alone.
   */
  seeMembers(
    _user: Viewer,
    role: GroupRole | null,
    group: { membersHidden: boolean },
  ): boolean {
    return !group.membersHidden || atLeast(role, 'moderator');
  }

  /** Banning someone: a moderator or higher, above the target's rank. */
  ban(user: Viewer, role: GroupRole | null, target: Target): boolean {
    return (
      target.memberActorId !== user.actorId &&
      atLeast(role, 'moderator') &&
      rankOf(target.role) < rankOf(role)
    );
  }

  /**
   * Removing someone's row: kicking a member, refusing a request, taking
   * back an invitation, lifting a ban. Leaving is `leave`, not this.
   */
  remove(user: Viewer, role: GroupRole | null, target: Target): boolean {
    return this.ban(user, role, target);
  }

  /**
   * Giving an active member `next`. Admins give roles below their own to
   * members below them; owners give any, owner included. Anyone may step
   * down to a lower role (the last owner is held back elsewhere).
   */
  setRole(
    user: Viewer,
    role: GroupRole | null,
    target: Target,
    next: GroupRole,
  ): boolean {
    if (target.memberActorId === user.actorId) {
      return rankOf(next) < rankOf(target.role);
    }
    return (
      atLeast(role, 'admin') &&
      rankOf(target.role) < rankOf(role) &&
      (rankOf(next) < rankOf(role) || role === 'owner')
    );
  }
}
