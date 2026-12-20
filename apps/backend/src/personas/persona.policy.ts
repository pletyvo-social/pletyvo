import { Policy } from '@nestjs/authorization';
import { atLeast, type GroupRole } from '../groups/group-options.js';
import type { Viewer } from '../common/viewer.js';
import type { User } from '../users/user.entity.js';
import type { PersonaOwnerVisibility } from './persona-options.js';

interface PersonaRecord {
  ownerActorId: string;
  ownerVisibleTo: PersonaOwnerVisibility;
  deletedAt: Date | null;
}

/**
 * Who learns whose a persona is, and who changes it. `role` is the viewer's
 * role in the persona's group as an active member, null when they aren't one.
 */
@Policy()
export class PersonaPolicy {
  /**
   * Its owner, and the group's moderators and up, always: they handle
   * reports, a deleted persona's old posts too. Other active members, while
   * it lives and its owner shows themselves to members. Never anyone else:
   * not readers of an open group, not other servers.
   */
  seeOwner(
    viewer: Viewer | null,
    persona: PersonaRecord,
    role: GroupRole | null,
  ): boolean {
    if (viewer?.actorId === persona.ownerActorId) return true;
    if (atLeast(role, 'moderator')) return true;
    return (
      persona.deletedAt === null &&
      persona.ownerVisibleTo === 'members' &&
      role !== null
    );
  }

  /**
   * Changing or deleting it: its owner, while an active member of its group
   * (who leaves keeps their personas, hidden, until they're back).
   */
  manage(user: User, persona: PersonaRecord, role: GroupRole | null): boolean {
    return user.actorId === persona.ownerActorId && role !== null;
  }
}
