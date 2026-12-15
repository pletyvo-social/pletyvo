/**
 * What an actor is. Stored as text with a CHECK constraint
 * (`actors_type_check`): a new type needs a migration that widens it.
 *
 * A `persona` is a profile someone made for one group (`personas`): it
 * writes there in its own name, and is no person: it has no wall, profile,
 * friends or memberships of its own.
 */
export const ACTOR_TYPES = ['person', 'group', 'persona'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];
