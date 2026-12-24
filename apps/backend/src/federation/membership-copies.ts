import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import { newId } from '../common/ids.js';
import { EndedGroupMembership } from '../groups/ended-group-membership.entity.js';
import type { GroupRole, MemberStatus } from '../groups/group-options.js';
import { GroupMember } from '../groups/group-member.entity.js';

/**
 * Which membership news is about, as the group's server names it: its row
 * there (a new one each time the person joins, asks or is invited; UUIDv7,
 * so a later one sorts after), and how often that row changed.
 */
export interface MembershipRef {
  id: string;
  revision: number;
}

/** The largest value of the `integer` column that keeps it. */
const MAX_REVISION = 2 ** 31 - 1;

const refSchema = z.tuple([
  z.uuid().toLowerCase(),
  z
    .string()
    .regex(/^\d{1,10}$/)
    .transform(Number)
    .pipe(z.int().max(MAX_REVISION))
    .default(0),
]);

/**
 * The address a group's activities name a membership by (`instrument`),
 * with its revision unless it ended: `{group}#memberships/{id}/{revision}`.
 */
export function membershipRef(group: URL, id: string, revision?: number): URL {
  const tail = revision === undefined ? '' : `/${revision}`;
  return new URL(`${group.href}#memberships/${id}${tail}`);
}

/** What `uri` names if it is a membership of `group` (its id); null otherwise. */
export function readMembershipRef(
  group: string,
  uri: string | undefined,
): MembershipRef | null {
  const prefix = `${group}#memberships/`;
  if (!uri?.startsWith(prefix)) return null;
  const parts = refSchema.safeParse(uri.slice(prefix.length).split('/'));
  return parts.success ? { id: parts.data[0], revision: parts.data[1] } : null;
}

/** What news of a membership does to the copy here. */
export type CopyStep = 'ignore' | 'insert' | 'update' | 'replace';

/**
 * What news about the membership `ref` does, with `copy` kept here and
 * `ended`, the newest one known to have ended: older news is ignored, and
 * a later membership takes the place of an earlier one, whose end never
 * came. News that names none (an older server) is taken as it comes.
 */
export function stepFor(
  copy: Pick<GroupMember, 'originId' | 'revision'> | null,
  ended: string | null,
  ref: MembershipRef | null,
): CopyStep {
  if (!ref) return copy ? 'update' : 'insert';
  if (ended !== null && ref.id <= ended) return 'ignore';
  if (!copy) return 'insert';
  if (copy.originId === null) return 'update';
  if (ref.id === copy.originId)
    return ref.revision >= copy.revision ? 'update' : 'ignore';
  return ref.id > copy.originId ? 'replace' : 'ignore';
}

/** Whose membership, in which group. */
export interface MembershipOwner {
  groupActorId: string;
  memberActorId: string;
}

/** How a membership stands on the group's server. */
export interface MembershipNews {
  status: Exclude<MemberStatus, 'banned'>;
  joinedAt: Date | null;
  /** The role there; left out: a member. */
  role?: GroupRole;
  ref: MembershipRef | null;
}

export interface AppliedNews {
  /** The copy as it was; null when there was none. */
  before: GroupMember | null;
  after: GroupMember;
  /** `before` was an earlier membership: it ended, and `after` is another row. */
  replaced: boolean;
}

/**
 * The copies this server keeps of its people's memberships in groups of
 * other servers: every change to one goes through here, one at a time per
 * group, so that news that comes late (an activity delivered again, an
 * answer asked for earlier) changes nothing (`stepFor()`). What follows a
 * change (notifications, the group's posts) is the caller's.
 */
@Injectable()
export class MembershipCopies {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  /**
   * Keeps the membership as `news` says; null when it changes nothing,
   * being older than what is known, or when `allow` refuses the step.
   */
  apply(
    own: MembershipOwner,
    news: MembershipNews,
    allow: (step: CopyStep, copy: GroupMember | null) => boolean = () => true,
  ): Promise<AppliedNews | null> {
    return this.held(own, async (manager) => {
      const before = await manager.findOneBy(GroupMember, own);
      const ended = await manager.findOneBy(EndedGroupMembership, own);
      const step = stepFor(before, ended?.originId ?? null, news.ref);
      if (step === 'ignore' || !allow(step, before)) return null;
      const state = {
        status: news.status,
        // Kept as a member whatever its server says: a role above it would
        // give powers over what this server keeps (deleting its copies).
        role: 'member' as const,
        originRole: news.role ?? ('member' as const),
        joinedAt:
          news.status === 'active'
            ? (news.joinedAt ??
              (step === 'update' ? before?.joinedAt : null) ??
              new Date())
            : null,
        ...(news.ref && {
          originId: news.ref.id,
          revision: news.ref.revision,
        }),
      };
      let id = before?.id;
      if (id && step === 'update') {
        await manager.update(GroupMember, { id }, state);
      } else {
        if (before) await this.drop(manager, before);
        id = newId();
        await manager.insert(GroupMember, { id, ...own, ...state });
      }
      const after = await manager.findOneByOrFail(GroupMember, { id });
      return { before, after, replaced: step === 'replace' };
    });
  }

  /**
   * Ends the membership kept here; the copy as it was, or null when none
   * ended. `id`: the one that ended there, so a later one stays, and
   * nothing brings that one back. `asked`: when its server was asked, when
   * it answers that there is none, so a copy made or changed since stays.
   * `statuses`: when no `id` says which, only a copy that has one of them.
   */
  end(
    own: MembershipOwner,
    {
      id,
      asked,
      statuses,
    }: { id?: string; asked?: Date; statuses?: MemberStatus[] } = {},
  ): Promise<GroupMember | null> {
    return this.held(own, async (manager) => {
      if (id) await this.noteEnded(manager, own, id);
      const copy = await manager.findOneBy(GroupMember, own);
      if (!copy) return null;
      if (id) {
        if (copy.originId !== null && copy.originId > id) return null;
      } else if (
        (asked && copy.updatedAt >= asked) ||
        (statuses && !statuses.includes(copy.status))
      ) {
        return null;
      }
      await this.drop(manager, copy);
      return copy;
    });
  }

  private async drop(manager: EntityManager, copy: GroupMember): Promise<void> {
    await manager.delete(GroupMember, { id: copy.id });
    if (copy.originId) await this.noteEnded(manager, copy, copy.originId);
  }

  private async noteEnded(
    manager: EntityManager,
    { groupActorId, memberActorId }: MembershipOwner,
    id: string,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO ended_group_memberships AS e (group_actor_id, member_actor_id, origin_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (group_actor_id, member_actor_id)
       DO UPDATE SET origin_id = GREATEST(e.origin_id, EXCLUDED.origin_id)`,
      [groupActorId, memberActorId, id],
    );
  }

  /** `work` in a transaction that holds the group, as RemoteGroupMemberships.forget() does. */
  private held<T>(
    { groupActorId }: MembershipOwner,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (manager) => {
      await manager.query('SELECT id FROM actors WHERE id = $1 FOR UPDATE', [
        groupActorId,
      ]);
      return work(manager);
    });
  }
}
