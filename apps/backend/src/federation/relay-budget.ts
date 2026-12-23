import type { DataSource } from 'typeorm';

/** The time one request here may spend fetching pictures and people from other servers. */
const REQUEST_BUDGET_MS = 8_000;

/** A picture that may still come: its server was silent, busy or out of time. */
export const LATER: unique symbol = Symbol('later');

/**
 * What is left of a request's time for fetching from other servers: what
 * isn't fetched in it is fetched by a later one (a picture, someone in a
 * list), so a slow server holds no request for long.
 */
export class Budget {
  /**
   * Whether something wasn't had that may still come: work in the
   * background is then done again (RemotePeopleService.bringWall()).
   */
  incomplete = false;
  private readonly until: number;

  /** `ms`: longer for work in the background, which holds no request. */
  constructor(ms = REQUEST_BUDGET_MS) {
    this.until = Date.now() + ms;
  }

  left(): number {
    return this.until - Date.now();
  }

  spent(): boolean {
    return this.left() < 250;
  }
}

/** `work` for each of `items`, `atOnce` at a time, in order. */
export async function inTurns<T, R>(
  items: T[],
  atOnce: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += atOnce)
    results.push(...(await Promise.all(items.slice(i, i + atOnce).map(work))));
  return results;
}

/**
 * The database's time: what a copy here changed since is newer than an
 * answer of another server asked for then.
 */
export async function databaseNow(db: DataSource): Promise<Date> {
  const [{ now }] = (await db.query('SELECT now() AS now')) as { now: Date }[];
  return now;
}
