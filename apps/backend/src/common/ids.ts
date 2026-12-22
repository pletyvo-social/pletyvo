import { randomUUIDv7 } from 'node:crypto';

/**
 * A new row id: UUIDv7, so ids sort by creation time (cursor paging, index
 * locality). The database makes one for a row inserted without it
 * (`DEFAULT uuidv7()`); this is for an id needed before the INSERT, such as
 * for an address built from it (`/posts/{id}`).
 */
export function newId(): string {
  return randomUUIDv7();
}

/**
 * A new id that sorts after `previous`: for rows whose id is their order
 * and a paging cursor (messages), made while the order is locked. Ids made
 * within one millisecond don't sort by when they were made, and another
 * instance's clock may run ahead: then this one is of the millisecond
 * after `previous`.
 */
export function newIdAfter(previous: string | null): string {
  const id = newId();
  if (previous === null || id > previous) return id;
  const time = (parseInt(previous.replace('-', '').slice(0, 12), 16) + 1)
    .toString(16)
    .padStart(12, '0');
  // `tttttttt-tttt-7…`: the time, then the new id's version and random bits.
  return `${time.slice(0, 8)}-${time.slice(8)}${id.slice(13)}`;
}

/**
 * A new id as if made at `time` (never later than now): for what another
 * server wrote earlier and is kept here only now, so that it sorts where it
 * was written, among the rest.
 */
export function newIdAt(time: Date): string {
  const at = Math.max(0, Math.min(time.getTime(), Date.now()));
  const hex = at.toString(16).padStart(12, '0');
  // `tttttttt-tttt-7…`: the time, then the new id's version and random bits.
  return `${hex.slice(0, 8)}-${hex.slice(8)}${newId().slice(13)}`;
}
