/**
 * What an actor is. Stored as text with a CHECK constraint
 * (`actors_type_check`): a new type needs a migration that widens it.
 */
export const ACTOR_TYPES = ['person', 'group'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];
