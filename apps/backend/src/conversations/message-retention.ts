import { z } from 'zod';

/** The shortest retention a chat can have: ten minutes. */
export const MIN_RETENTION_MINUTES = 10;
/** The longest: 3650 days. */
export const MAX_RETENTION_MINUTES = 5_256_000;

const MINUTES_PER_DAY = 1440;
const PATTERN = /^(0|[1-9]\d*[md])$/;

/**
 * How long a chat keeps its messages, as people and servers write it:
 * `0` (they are kept), `<n>m` minutes or `<n>d` days, from `10m` to
 * `3650d`. Read as minutes, `0` for off: the env variable, the API, what
 * other servers send, and the encrypted notice of a change all use it.
 */
export const retentionSchema = z
  .string()
  .regex(PATTERN, 'expected 0, or a duration such as 10m or 90d')
  .transform((value) => {
    if (value === '0') return 0;
    const amount = Number(value.slice(0, -1));
    return value.endsWith('d') ? amount * MINUTES_PER_DAY : amount;
  })
  .refine(
    (minutes) =>
      minutes === 0 ||
      (minutes >= MIN_RETENTION_MINUTES && minutes <= MAX_RETENTION_MINUTES),
    'expected 0, or 10m to 3650d',
  );

/**
 * A retention as text, checked as `retentionSchema` checks it and kept as
 * written: for a schema that is both written and read (a catch-up page).
 */
export const retentionTextSchema = z
  .string()
  .refine(
    (value) => retentionSchema.safeParse(value).success,
    'expected 0, or 10m to 3650d',
  );

/** Minutes as `retentionSchema` reads them: whole days as `<n>d`; null and 0 as `0`. */
export function formatRetention(minutes: number | null): string {
  if (!minutes) return '0';
  return minutes % MINUTES_PER_DAY === 0
    ? `${minutes / MINUTES_PER_DAY}d`
    : `${minutes}m`;
}

/** A conversation's column: null when its messages are kept. */
export function retentionOf(minutes: number): number | null {
  return minutes === 0 ? null : minutes;
}
