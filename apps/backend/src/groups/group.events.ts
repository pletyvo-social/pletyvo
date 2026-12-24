/**
 * Emitted (`@nestjs/event-emitter`) once a change to a membership is
 * committed, for whatever acts on it later: notifications tell the people.
 */
export const GROUP_EVENTS = {
  /** A moderator invited someone. */
  invited: 'group.invited',
  /** Someone asked to join. */
  joinRequested: 'group.join_requested',
  /** A moderator approved a request to join. */
  approved: 'group.approved',
  /**
   * A request to join or an invitation ended without a membership: taken
   * back, turned down, refused or banned.
   */
  withdrawn: 'group.withdrawn',
  /**
   * Someone started or stopped moderating the group (a role given or taken,
   * a ban, leaving, being removed): what they are shown of its requests to
   * join changes.
   */
  accessChanged: 'group.access_changed',
  /**
   * A group on another server says the role of a member here changed: it is
   * read again there.
   */
  roleChangedThere: 'group.role_changed_there',
} as const;

export interface GroupEvent {
  groupId: string;
  /** The membership row. */
  membershipId: string;
  /** Who did it: the moderator, or the member themself. */
  actorId: string;
  /** Whose membership it is. */
  memberActorId: string;
}
