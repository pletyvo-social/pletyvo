/**
 * Who learns that a persona is someone's: `members`, every active member
 * of its group (its posts say "written by …"); `moderators`, the group's
 * moderators and up alone. Its owner always knows, and so do moderators.
 * Mirrored by `personas_owner_visible_to_check`.
 */
export const PERSONA_OWNER_VISIBILITIES = ['members', 'moderators'] as const;
export type PersonaOwnerVisibility =
  (typeof PERSONA_OWNER_VISIBILITIES)[number];

/** Live personas one person may have in one group. */
export const MAX_PERSONAS_PER_GROUP = 3;
export const MAX_PERSONA_NAME_LENGTH = 50;
export const MAX_PERSONA_BIO_LENGTH = 500;
