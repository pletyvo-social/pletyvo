import type { EntityManager } from 'typeorm';
import { Group } from './group.entity.js';

/**
 * Locks a group's row until the transaction ends, and reads it fresh. Every
 * change to a group's membership or settings takes this lock first, so they
 * happen one at a time per group: two owners stepping down at once can't
 * leave it with none, and a role checked is still the role when it's used.
 */
export function lockGroup(
  manager: EntityManager,
  groupActorId: string,
): Promise<Group | null> {
  return manager.findOne(Group, {
    where: { actorId: groupActorId },
    lock: { mode: 'pessimistic_write' },
  });
}
