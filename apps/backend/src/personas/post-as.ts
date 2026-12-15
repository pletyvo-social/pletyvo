import { HttpStatus, Injectable } from '@nestjs/common';
import { type EntityManager, IsNull } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import { atLeast, type GroupRole } from '../groups/group-options.js';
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

/**
 * Decides whom a person writes as on a wall (`as` of a new post or
 * comment): themselves, by default; on a group's wall, the group itself
 * (its moderators and up) or a live persona of theirs made for that group.
 * Whether they may write there at all is PostPolicy's call, made first.
 */
@Injectable()
export class PostAs {
  /**
   * Within the transaction that writes: a persona is read under a share
   * lock, so it isn't deleted until what it writes is in.
   */
  async resolve(
    manager: EntityManager,
    user: User,
    wall: PostAsWall,
    as: string | undefined,
  ): Promise<PostAuthor> {
    if (as === undefined || as === user.actorId) {
      return { authorActorId: user.actorId, postedByActorId: null };
    }
    if (wall.actor.type !== 'group') throw cannotPostAs();
    if (as === wall.actor.id) {
      if (!atLeast(wall.role, 'moderator')) throw cannotPostAs();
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
