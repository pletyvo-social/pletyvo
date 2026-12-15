import { HttpStatus, Injectable } from '@nestjs/common';
import { type EntityManager, IsNull } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import { lockGroup } from '../groups/group-lock.js';
import { GroupMember } from '../groups/group-member.entity.js';
import {
  canPostInGroup,
  canWriteAsGroup,
  type GroupRole,
} from '../groups/group-options.js';
import { activeRole } from '../groups/groups.service.js';
import type { User } from '../users/user.entity.js';
import { Persona } from './persona.entity.js';

/** Whose name a post or comment goes out in, and who wrote it then. */
export interface PostAuthor {
  authorActorId: string;
  /** The person, when the author is a persona of theirs or the group. */
  postedByActorId: string | null;
}

/** The wall written on: whose it is, and the writer's role there. */
export interface PostAsWall {
  actor: Pick<Actor, 'id' | 'type'>;
  role: GroupRole | null;
}

export const cannotPostAs = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'CANNOT_POST_AS',
    'errors.personas.cannotPostAs',
  );

const notAMember = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    'NOT_A_MEMBER',
    'errors.groups.notAMember',
  );

/**
 * Decides whom a person writes as on a wall (`as` of a new post or
 * comment): themselves, by default; on a group's wall, the group itself
 * (its moderators and up, and its members when it lets them) or a live
 * persona of theirs made for that group.
 * Whether they may write there at all is PostPolicy's call, made first.
 */
@Injectable()
export class PostAs {
  /**
   * Within the transaction that writes. Writing as a persona or as the
   * group takes the group's lock first (as every change of membership
   * does) and reads the writer's role under it, so a ban, a departure or a
   * demotion that came first holds (for a new post, `post`, the group's
   * post policy too); then the persona, under a share lock, so it isn't
   * deleted until what it writes is in.
   */
  async resolve(
    manager: EntityManager,
    user: User,
    wall: PostAsWall,
    as: string | undefined,
    { post = false }: { post?: boolean } = {},
  ): Promise<PostAuthor> {
    if (as === undefined || as === user.actorId) {
      return { authorActorId: user.actorId, postedByActorId: null };
    }
    if (wall.actor.type !== 'group') throw cannotPostAs();
    const group = await lockGroup(manager, wall.actor.id);
    const role = activeRole(
      await manager.findOneBy(GroupMember, {
        groupActorId: wall.actor.id,
        memberActorId: user.actorId,
      }),
    );
    if (!role) throw notAMember();
    // A new post (`post`), not a comment: as the group lets its members
    // post now, whatever it did when the request came.
    if (post && (!group || !canPostInGroup(role, group.postPolicy))) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'WALL_CLOSED',
        'errors.posts.wallClosed',
      );
    }
    if (as === wall.actor.id) {
      // Its moderators and up; its members too when it lets them, as it
      // does now.
      if (!group || !canWriteAsGroup(role, group.membersWriteAsGroup)) {
        throw cannotPostAs();
      }
      return { authorActorId: as, postedByActorId: user.actorId };
    }
    const persona = await manager.findOne(Persona, {
      where: {
        actorId: as,
        ownerActorId: user.actorId,
        groupActorId: wall.actor.id,
        deletedAt: IsNull(),
      },
      lock: { mode: 'pessimistic_read' },
    });
    if (!persona) throw cannotPostAs();
    return { authorActorId: as, postedByActorId: user.actorId };
  }
}
