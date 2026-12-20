/// <reference lib="esnext.temporal" />

/** A database time as the `Temporal.Instant` ActivityPub objects take. */
export function toInstant(date: Date): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(date.getTime());
}

/** An ActivityPub time as a database `Date`. */
export function toDate(instant: Temporal.Instant): Date {
  return new Date(instant.epochMilliseconds);
}
