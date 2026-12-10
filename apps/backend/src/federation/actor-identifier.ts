import { z } from 'zod';
import type { ActorType } from '../actors/actor-type.js';
import { ACTOR_SEGMENTS } from '../instance/instance-urls.js';
import { LOCAL_NAME_PATTERN } from '../instance/local-name.js';

/**
 * Fedify knows each local actor by one string, its "identifier", and builds
 * the actor's addresses from it with one route (`/{+identifier}`). Ours is
 * the actor's path below the origin, `users/{name}` or `groups/{slug}`, so
 * people and groups keep the addresses of docs/urls.md under one route.
 */
export interface LocalActorRef {
  type: ActorType;
  name: string;
}

const TYPES_BY_SEGMENT = new Map<string, ActorType>(
  Object.entries(ACTOR_SEGMENTS).map(([type, segment]) => [
    segment,
    type as ActorType,
  ]),
);

const IDENTIFIER_PATTERN = new RegExp(
  `^(${Object.values(ACTOR_SEGMENTS).join('|')})/${LOCAL_NAME_PATTERN.source.slice(1)}`,
);

const identifierSchema = z
  .string()
  .regex(IDENTIFIER_PATTERN)
  .transform((identifier): LocalActorRef => {
    const [segment, name] = identifier.split('/');
    return { type: TYPES_BY_SEGMENT.get(segment)!, name };
  });

/** The actor an identifier names, or null when it names none (any other path). */
export function parseActorIdentifier(identifier: string): LocalActorRef | null {
  const parsed = identifierSchema.safeParse(identifier);
  return parsed.success ? parsed.data : null;
}

/** `users/olena`, `groups/makers`. */
export function actorIdentifier({ type, name }: LocalActorRef): string {
  const identifier = `${ACTOR_SEGMENTS[type]}/${name}`;
  // Names reach here from the database; anything else is a bug.
  identifierSchema.parse(identifier);
  return identifier;
}
