import { randomUUIDv7 } from 'node:crypto';

/**
 * A new row id: UUIDv7, so ids sort by creation time (cursor paging, index
 * locality). Made in the app rather than by the database, so an address
 * built from the id (`/posts/{id}`) can be written in the same INSERT.
 */
export function newId(): string {
  return randomUUIDv7();
}
